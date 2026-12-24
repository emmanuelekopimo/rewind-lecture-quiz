import type { LlmClient } from "./llm.js";
import { referenceFor } from "./material.js";
import { MARK_SCHEMA, markSystem, markUser } from "./prompts.js";
import type { FeedbackStyle, MarkResult, Question, SourceChunk } from "./types.js";
import { contentTokens, normalize, similarity } from "./text.js";

/** A key point counts as made when this share of its words is in the answer. */
const POINT_RECALL = 0.6;
const MAX_ANSWER_CHARS = 1500;

export interface MarkOptions {
  /** Used only for short answers the rules can't settle. Without it, the rules decide. */
  llm?: LlmClient;
  style?: FeedbackStyle;
}

/**
 * Marks one answer. Multiple choice and true or false are marked by rules.
 * A short answer is marked by rules when they are sure (every key point
 * made, or nothing written), and by the AI grader otherwise, so most
 * answers cost nothing and need no network. Every result says where in the
 * lecture to look again.
 */
export async function markAnswer(
  question: Question,
  answer: string | number,
  chunk: SourceChunk | undefined,
  options: MarkOptions = {}
): Promise<MarkResult> {
  const style = options.style ?? "standard";
  const reference = chunk ? referenceFor(chunk) : { sourceId: question.sourceId, label: "Read your notes again" };
  const base = { questionId: question.id, reference, missedPoints: [] as string[] };

  if (question.type !== "short_answer") {
    const chosen = optionIndex(question, answer);
    const right = question.answerIndex ?? -1;
    const correct = chosen === right;
    const rightText = question.options?.[right] ?? "";
    return {
      ...base,
      score: correct ? 1 : 0,
      correct,
      markedBy: "rules",
      feedback: correct ? phrase(style, "right", question.explanation) : phrase(style, "wrong", question.explanation, rightText),
    };
  }

  const text = String(answer ?? "").slice(0, MAX_ANSWER_CHARS).trim();
  const keyPoints = question.keyPoints ?? [];
  const made = keyPoints.filter((p) => pointMade(p, text));
  const missed = keyPoints.filter((p) => !made.includes(p));

  if (contentTokens(text).length < 2) {
    return { ...base, score: 0, correct: false, missedPoints: keyPoints, markedBy: "rules", feedback: phrase(style, "empty", question.modelAnswer ?? "") };
  }
  if (keyPoints.length > 0 && missed.length === 0) {
    return { ...base, score: 1, correct: true, markedBy: "rules", feedback: phrase(style, "right", question.explanation) };
  }

  if (options.llm) {
    try {
      const graded = await options.llm.json<{ score: number; missed_points: string[]; feedback: string }>({
        system: markSystem(style),
        user: markUser({ prompt: question.prompt, modelAnswer: question.modelAnswer ?? "", keyPoints, evidence: question.evidence, answer: text }),
        schema: MARK_SCHEMA as unknown as Record<string, unknown>,
        schemaName: "short_answer_mark",
        temperature: 0,
      });
      let score = graded.score >= 0.75 ? 1 : graded.score >= 0.25 ? 0.5 : 0;
      // A guard against answers that talk the grader into full marks: full
      // marks when the answer shares no key point and almost no words with
      // the model answer is held at half.
      const overlap = similarity(text, `${question.modelAnswer ?? ""} ${keyPoints.join(" ")}`);
      if (score === 1 && made.length === 0 && overlap < 0.08) score = 0.5;
      const missedPoints = (graded.missed_points ?? []).filter((p) => keyPoints.some((k) => normalize(k) === normalize(p)));
      return {
        ...base,
        score,
        correct: score === 1,
        missedPoints: score === 1 ? [] : missedPoints.length ? missedPoints : missed,
        markedBy: "ai",
        feedback: graded.feedback?.trim() || phrase(style, score === 1 ? "right" : "partial", question.explanation, missed.join("; ")),
      };
    } catch {
      // The grader is down: fall through to the rules.
    }
  }

  const score = keyPoints.length === 0 ? 0 : made.length === 0 ? 0 : 0.5;
  return {
    ...base,
    score,
    correct: false,
    missedPoints: missed,
    markedBy: "rules",
    feedback: score > 0 ? phrase(style, "partial", question.explanation, missed.join("; ")) : phrase(style, "wrong", question.explanation, question.modelAnswer ?? ""),
  };
}

/** Accepts an index, a letter (A to D), the option's text, or true/false. */
export function optionIndex(question: Question, answer: string | number): number {
  const options = question.options ?? [];
  if (typeof answer === "number") return Number.isInteger(answer) && answer >= 0 && answer < options.length ? answer : -1;
  const a = normalize(String(answer));
  if (/^[a-d]$/.test(a) && options.length === 4) return a.charCodeAt(0) - 97;
  if (/^\d$/.test(a)) return Number(a) < options.length ? Number(a) : -1;
  if (question.type === "true_false") {
    if (["true", "t", "yes"].includes(a)) return 0;
    if (["false", "f", "no"].includes(a)) return 1;
  }
  return options.findIndex((o) => normalize(o) === a);
}

/** True when the answer carries most of a key point's words. */
export function pointMade(point: string, answer: string): boolean {
  const need = contentTokens(point);
  if (need.length === 0) return false;
  const have = new Set(contentTokens(answer));
  return need.filter((w) => have.has(w)).length / need.length >= POINT_RECALL;
}

type Kind = "right" | "wrong" | "partial" | "empty";

/** Rule-based feedback lines, in the student's chosen style. */
function phrase(style: FeedbackStyle, kind: Kind, explanation: string, extra = ""): string {
  const e = explanation.trim();
  const lines: Record<FeedbackStyle, Record<Kind, string>> = {
    standard: {
      right: `Correct. ${e}`,
      wrong: extra ? `Not quite. The answer is: ${extra}. ${e}` : `Not quite. ${e}`,
      partial: `Partly right. Add: ${extra}.`,
      empty: `No answer given. A good answer: ${extra}`,
    },
    simple: {
      right: `Yes, that is right. ${e}`,
      wrong: extra ? `No. The right answer is: ${extra}. ${e}` : `No. ${e}`,
      partial: `Some of it is right. You also need: ${extra}.`,
      empty: `You did not write an answer. You can say: ${extra}`,
    },
    pidgin: {
      right: `Correct! You don get am. ${e}`,
      wrong: extra ? `E no correct. The answer na: ${extra}. ${e}` : `E no correct. ${e}`,
      partial: `You don catch some part. Add this one: ${extra}.`,
      empty: `You no write anything. You fit talk say: ${extra}`,
    },
  };
  return lines[style][kind].replace(/\s+/g, " ").trim();
}
