import type { Question, SourceChunk } from "./types.js";
import type { RawQuestion } from "./prompts.js";
import { contentTokens, evidenceSupport, normalize, similarity } from "./text.js";

/** A quote must match its passage at least this well to count as grounded. */
export const MIN_EVIDENCE_SUPPORT = 0.8;
/** Two questions this alike are the same question. */
export const DUPLICATE_SIMILARITY = 0.6;

export type Check = { ok: true; question: Omit<Question, "id"> } | { ok: false; reason: string };

const BANNED_OPTIONS = /^(all|none|both) of the (above|options)|^(a|b) and (b|c)$/i;

/**
 * Turns one raw question from the model into a checked question, or says why
 * it was thrown out. These checks are what keep the quiz honest: a question
 * whose quote is not in the lecture, whose options repeat, or whose answer
 * is given away in the question never reaches a student.
 */
export function checkQuestion(raw: RawQuestion, chunks: Map<string, SourceChunk>): Check {
  const prompt = raw.prompt?.trim() ?? "";
  if (prompt.length < 12) return { ok: false, reason: "question too short" };

  const chunk = chunks.get(raw.source_id?.trim());
  if (!chunk) return { ok: false, reason: `unknown passage "${raw.source_id}"` };

  const evidence = raw.evidence?.trim() ?? "";
  if (contentTokens(evidence).length < 2) return { ok: false, reason: "no quote from the lecture" };
  const support = evidenceSupport(evidence, chunk.text);
  if (support < MIN_EVIDENCE_SUPPORT) return { ok: false, reason: `quote not found in passage ${chunk.id}` };

  const base = {
    prompt,
    explanation: raw.explanation?.trim() || "",
    topic: tidyTopic(raw.topic),
    difficulty: raw.difficulty,
    sourceId: chunk.id,
    evidence,
  };

  if (raw.type === "multiple_choice") {
    const options = (raw.options ?? []).map((o) => o.trim()).filter(Boolean);
    if (options.length !== 4) return { ok: false, reason: "multiple choice needs 4 options" };
    if (options.some((o) => BANNED_OPTIONS.test(o))) return { ok: false, reason: "uses all/none of the above" };
    if (new Set(options.map(normalize)).size !== 4) return { ok: false, reason: "options repeat" };
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++)
        if (similarity(options[i]!, options[j]!) >= 0.9) return { ok: false, reason: "two options say the same thing" };
    if (!Number.isInteger(raw.answer_index) || raw.answer_index < 0 || raw.answer_index > 3)
      return { ok: false, reason: "answer index out of range" };
    const right = options[raw.answer_index]!;
    if (contentTokens(right).length >= 3 && normalize(prompt).includes(normalize(right)))
      return { ok: false, reason: "question gives the answer away" };
    return { ok: true, question: { ...base, type: "multiple_choice", options, answerIndex: raw.answer_index } };
  }

  if (raw.type === "true_false") {
    const options = (raw.options ?? []).map((o) => normalize(o));
    let answerIndex = raw.answer_index;
    // Accept ["False", "True"] by flipping it into the usual order.
    if (options[0] === "false" && options[1] === "true") answerIndex = answerIndex === 0 ? 1 : 0;
    else if (!(options[0] === "true" && options[1] === "false")) return { ok: false, reason: "true or false needs True and False" };
    if (answerIndex !== 0 && answerIndex !== 1) return { ok: false, reason: "answer index out of range" };
    return { ok: true, question: { ...base, type: "true_false", options: ["True", "False"], answerIndex } };
  }

  if (raw.type === "short_answer") {
    const modelAnswer = raw.model_answer?.trim() ?? "";
    const keyPoints = (raw.key_points ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 4);
    if (!modelAnswer) return { ok: false, reason: "short answer needs a model answer" };
    if (keyPoints.length === 0) return { ok: false, reason: "short answer needs key points" };
    return { ok: true, question: { ...base, type: "short_answer", modelAnswer, keyPoints } };
  }

  return { ok: false, reason: `unknown question type "${raw.type}"` };
}

/** True when `prompt` asks the same thing as any of `existing`. */
export function isDuplicate(prompt: string, existing: Array<{ prompt: string }>): boolean {
  return existing.some((q) => similarity(prompt, q.prompt) >= DUPLICATE_SIMILARITY);
}

export function tidyTopic(topic: string | undefined): string {
  const t = (topic ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "General";
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Folds topic names that mean the same thing ("Inflation" and "inflation
 * rate") into one, keeping the first name seen, so mastery is tracked per
 * idea rather than per wording.
 */
export function mergeTopics<T extends { topic: string }>(items: T[]): T[] {
  const names: string[] = [];
  return items.map((item) => {
    const match = names.find((n) => normalize(n) === normalize(item.topic) || similarity(n, item.topic) >= 0.5);
    if (match) return { ...item, topic: match };
    names.push(item.topic);
    return item;
  });
}
