import type { LectureMaterial, LectureReference, SourceChunk } from "./types.js";
import { formatClock, parseClock } from "./text.js";

/** Chunks shorter than this many words are joined to the next one. */
const MIN_WORDS = 35;
/** Chunks are cut once they pass this many words. */
const MAX_WORDS = 260;

const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);

/**
 * Cuts a timed transcript into chunks. Each paragraph that opens with a time
 * such as [12:30] starts a new chunk at that time. Lines such as "Part
 * starting at 1:00:00" (written when a long recording is transcribed in
 * parts) move the clock on, because times inside a part count from the start
 * of that part.
 */
export function chunkTranscript(transcript: string): SourceChunk[] {
  const paragraphs: Array<{ start: number; text: string }> = [];
  let partOffset = 0;
  for (const raw of transcript.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const part = /^part starting at\s+(\d{1,2}(?::\d{2}){1,2})\s*$/i.exec(line);
    if (part) {
      partOffset = parseClock(part[1]!) ?? partOffset;
      continue;
    }
    const timed = /^\[(\d{1,2}(?::\d{2}){1,2})\]\s*(.*)$/.exec(line);
    const at = timed ? parseClock(timed[1]!) : null;
    if (timed && at !== null) {
      paragraphs.push({ start: partOffset + at, text: timed[2] ?? "" });
    } else if (paragraphs.length > 0) {
      paragraphs[paragraphs.length - 1]!.text += " " + line;
    } else {
      paragraphs.push({ start: partOffset, text: line });
    }
  }

  const merged: Array<{ start: number; text: string }> = [];
  for (const p of splitLongParagraphs(paragraphs)) {
    const last = merged[merged.length - 1];
    if (last && wordCount(last.text) < MIN_WORDS && wordCount(last.text) + wordCount(p.text) <= MAX_WORDS) {
      last.text = `${last.text} ${p.text}`.trim();
    } else {
      merged.push({ ...p, text: p.text.trim() });
    }
  }

  return merged
    .filter((p) => p.text)
    .map((p, i) => ({ id: `t${i + 1}`, kind: "transcript" as const, startSeconds: p.start, text: p.text }));
}

/** A paragraph longer than this is cut into pieces with estimated times. */
const LONG_PARAGRAPH_WORDS = 110;
const PIECE_WORDS = 70;
/** Typical speaking rate, used when the next paragraph's time is unknown. */
const WORDS_PER_SECOND = 2.5;

/**
 * Transcription models sometimes give a long stretch of speech one time
 * only. Cut such a paragraph into pieces of about 70 words at sentence ends,
 * and give each piece a time estimated from its place in the paragraph:
 * spread evenly up to the next paragraph's time when it is known, or at a
 * normal speaking rate otherwise. This keeps "Listen again" within a few
 * seconds of the right moment.
 */
export function splitLongParagraphs(paragraphs: Array<{ start: number; text: string }>): Array<{ start: number; text: string }> {
  const out: Array<{ start: number; text: string }> = [];
  paragraphs.forEach((p, i) => {
    const words = p.text.trim().split(/\s+/).filter(Boolean);
    if (words.length <= LONG_PARAGRAPH_WORDS) {
      out.push(p);
      return;
    }
    const next = paragraphs[i + 1]?.start;
    const span = next !== undefined && next > p.start ? next - p.start : words.length / WORDS_PER_SECOND;
    const sentences = p.text.trim().match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [p.text];
    let piece: string[] = [];
    let before = 0;
    let pieceStart = 0;
    for (const sentence of sentences) {
      const n = sentence.trim().split(/\s+/).filter(Boolean).length;
      if (piece.length > 0 && piece.join(" ").split(/\s+/).length + n > PIECE_WORDS) {
        out.push({ start: Math.round(p.start + (pieceStart / words.length) * span), text: piece.join(" ").trim() });
        piece = [];
        pieceStart = before;
      }
      piece.push(sentence.trim());
      before += n;
    }
    if (piece.length) out.push({ start: Math.round(p.start + (pieceStart / words.length) * span), text: piece.join(" ").trim() });
  });
  return out;
}

/** The Lecture Explainer's note fields worth quizzing on, with a reader-facing heading. */
const NOTE_FIELDS: Array<[string, string]> = [
  ["main_content", "Main content"],
  ["key_terms", "Key terms"],
  ["note", "Important notes"],
  ["summary", "Summary"],
];

/**
 * Accepts the Lecture Explainer's JSON notes or plain markdown, and answers
 * markdown with a heading per section.
 */
export function notesToMarkdown(notes: string): string {
  const trimmed = notes.trim();
  if (!trimmed.startsWith("{")) return trimmed;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const sections = NOTE_FIELDS.filter(([key]) => typeof parsed[key] === "string" && String(parsed[key]).trim()).map(
      ([key, heading]) => {
        const body = String(parsed[key]).trim();
        // main_content has its own headings; keep them rather than wrap it.
        return /^#{1,6}\s/m.test(body) ? body : `## ${heading}\n\n${body}`;
      }
    );
    return sections.length > 0 ? sections.join("\n\n") : trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Cuts notes into chunks at their markdown headings, keeping each chunk's
 * heading so feedback can say "see Key terms in your notes". A long section
 * is cut further at paragraph breaks.
 */
export function chunkNotes(notes: string): SourceChunk[] {
  const markdown = notesToMarkdown(notes);
  const sections: Array<{ heading?: string; lines: string[] }> = [{ lines: [] }];
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (heading) sections.push({ heading: heading[1]!.replace(/[*_`]/g, "").trim(), lines: [] });
    else sections[sections.length - 1]!.lines.push(line);
  }

  const pieces: Array<{ heading?: string; text: string }> = [];
  for (const section of sections) {
    const paragraphs = section.lines
      .join("\n")
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    let current = "";
    for (const p of paragraphs) {
      if (current && wordCount(current) + wordCount(p) > MAX_WORDS) {
        pieces.push({ heading: section.heading, text: current });
        current = p;
      } else {
        current = current ? `${current} ${p}` : p;
      }
    }
    if (current) pieces.push({ heading: section.heading, text: current });
  }

  // Join a too-short piece to the next one under the same heading.
  const merged: typeof pieces = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.heading === p.heading && wordCount(last.text) < MIN_WORDS) last.text = `${last.text} ${p.text}`;
    else merged.push({ ...p });
  }

  return merged.map((p, i) => ({ id: `n${i + 1}`, kind: "notes" as const, heading: p.heading, text: p.text }));
}

/** All chunks of a lecture: the transcript first (it carries times), then the notes. */
export function chunkMaterial(material: LectureMaterial): SourceChunk[] {
  const chunks: SourceChunk[] = [];
  if (material.transcript?.trim()) chunks.push(...chunkTranscript(material.transcript));
  if (material.notes?.trim()) chunks.push(...chunkNotes(material.notes));
  return chunks;
}

/** Where a student should look again for a chunk. */
export function referenceFor(chunk: SourceChunk): LectureReference {
  if (chunk.kind === "transcript" && chunk.startSeconds !== undefined) {
    return { sourceId: chunk.id, startSeconds: chunk.startSeconds, label: `Listen again at ${formatClock(chunk.startSeconds)}` };
  }
  return { sourceId: chunk.id, label: chunk.heading ? `Read "${chunk.heading}" in your notes` : "Read your notes again" };
}
