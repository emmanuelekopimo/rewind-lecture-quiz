import type { LlmClient } from "./llm.js";
import { TOPICS_SCHEMA, TOPICS_SYSTEM, topicsUser } from "./prompts.js";
import type { SourceChunk } from "./types.js";
import { formatClock } from "./text.js";
import { tidyTopic } from "./validate.js";

export interface LectureTopic {
  id: string;
  name: string;
  summary: string;
  /** The passages that teach it. A quiz on this topic is written from these only. */
  sourceIds: string[];
  /** Where it starts in the recording, if the lecture has times. */
  startSeconds?: number;
}

export interface LectureOutline {
  title: string;
  topics: LectureTopic[];
}

/**
 * Lists the topics a lecture teaches, each tied to the passages that teach
 * it, so a student can pick what to be quizzed on. Passage ids the model
 * made up are dropped, and a passage no topic claimed is given to the
 * topic just before it, so picking every topic always covers the whole
 * lecture. If the model fails, the whole lecture is one topic.
 */
export async function extractTopics(chunks: SourceChunk[], llm: LlmClient, fallbackTitle = "Your lecture"): Promise<LectureOutline> {
  const ids = chunks.map((c) => c.id);
  const known = new Set(ids);
  let raw: { title?: string; topics?: Array<{ name?: string; summary?: string; passage_ids?: string[] }> } = {};
  try {
    raw = await llm.json({
      system: TOPICS_SYSTEM,
      user: topicsUser(chunks),
      schema: TOPICS_SCHEMA as unknown as Record<string, unknown>,
      schemaName: "lecture_topics",
      temperature: 0.2,
    });
  } catch {
    raw = {};
  }

  const topics: LectureTopic[] = [];
  for (const t of raw.topics ?? []) {
    const sourceIds = [...new Set((t.passage_ids ?? []).map((p) => p.trim()).filter((p) => known.has(p)))];
    const name = tidyTopic(t.name);
    if (sourceIds.length === 0 || !t.name?.trim()) continue;
    const existing = topics.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (existing) existing.sourceIds = [...new Set([...existing.sourceIds, ...sourceIds])];
    else topics.push({ id: "", name, summary: (t.summary ?? "").trim(), sourceIds });
  }

  if (topics.length === 0) {
    topics.push({ id: "", name: "Whole lecture", summary: "Everything the lecture covers.", sourceIds: ids });
  } else {
    // Give every unclaimed passage to the topic that covers the passage before it.
    const claimed = new Set(topics.flatMap((t) => t.sourceIds));
    ids.forEach((id, i) => {
      if (claimed.has(id)) return;
      const before = ids.slice(0, i).reverse().find((p) => claimed.has(p));
      const owner = topics.find((t) => before && t.sourceIds.includes(before)) ?? topics[0]!;
      owner.sourceIds.push(id);
      claimed.add(id);
    });
  }

  const order = new Map(ids.map((id, i) => [id, i]));
  const startOf = new Map(chunks.map((c) => [c.id, c.startSeconds]));
  for (const t of topics) {
    t.sourceIds.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    t.startSeconds = startOf.get(t.sourceIds[0]!);
  }
  topics.sort((a, b) => (order.get(a.sourceIds[0]!) ?? 0) - (order.get(b.sourceIds[0]!) ?? 0));
  topics.forEach((t, i) => (t.id = `topic${i + 1}`));

  return { title: raw.title?.trim() || fallbackTitle, topics };
}

/**
 * Joins transcripts of consecutive pieces of one recording into one timed
 * transcript, marking where each piece starts. Pieces where nobody spoke are
 * left out.
 */
export function joinTranscriptParts(parts: Array<{ startSeconds: number; text: string }>): string {
  return parts
    .filter((p) => p.text.trim() && p.text.trim() !== "NO_SPEECH")
    .sort((a, b) => a.startSeconds - b.startSeconds)
    .map((p) => `Part starting at ${formatClock(p.startSeconds)}\n\n${p.text.trim()}`)
    .join("\n\n");
}
