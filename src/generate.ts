import { createHash, randomUUID } from "node:crypto";
import type { LlmClient } from "./llm.js";
import { chunkMaterial } from "./material.js";
import { GENERATE_SYSTEM, QUESTIONS_SCHEMA, generateUser, type RawQuestion } from "./prompts.js";
import type { Difficulty, LectureMaterial, Question, QuestionType, Quiz, SourceChunk } from "./types.js";
import { checkQuestion, isDuplicate, mergeTopics } from "./validate.js";

export interface GenerateOptions {
  /** Questions in the quiz, 3 to 25. Default 10. */
  count?: number;
  types?: QuestionType[];
  /** Topics to aim at (used by drills). */
  focus?: string[];
  /** Questions the student has already seen, so they are not asked again. */
  avoidPrompts?: string[];
  /** Only write questions from these passages (the topics a student picked). */
  sourceIds?: string[];
  /**
   * The lecture's own topic for each passage (passage id to topic name). When
   * given, every question is labelled with the topic the student picked, not
   * the model's own wording, and the quiz spreads over those topics.
   */
  topicBySource?: Record<string, string>;
  /** Fixes the option order, for tests. Default: the quiz id. */
  seed?: string;
}

/** Passages sent in one call. A long lecture goes in several calls, side by side. */
const WORDS_PER_CALL = 5000;
const CALLS_AT_ONCE = 3;
/** Ask for this many more questions than needed, since the checks throw some out. */
const OVERDRAW = 1.5;

/**
 * Builds a quiz from a lecture.
 *
 * 1. Cut the lecture into numbered passages (`material.ts`).
 * 2. Ask the model for more questions than needed, each tied to a passage
 *    with a quote. A long lecture is sent in batches, side by side.
 * 3. Check every question (`validate.ts`): the quote must be in its passage,
 *    options must differ, the answer must not be in the question, no repeats.
 * 4. If too few pass, ask once more, aimed at the passages with no question.
 * 5. Pick the final set so every passage and topic is covered and the
 *    difficulty is mixed, then shuffle options so the right answer is not
 *    always in the same place.
 */
export async function generateQuiz(material: LectureMaterial, llm: LlmClient, options: GenerateOptions = {}): Promise<Quiz> {
  const count = Math.min(25, Math.max(3, Math.round(options.count ?? 10)));
  const types = options.types?.length ? options.types : (["multiple_choice", "true_false", "short_answer"] as QuestionType[]);
  const all = chunkMaterial(material);
  const chunks = options.sourceIds?.length ? all.filter((c) => options.sourceIds!.includes(c.id)) : all;
  if (chunks.length === 0) throw new QuizError("The lecture has no notes or transcript to make questions from.");
  const byId = new Map(chunks.map((c) => [c.id, c]));
  const id = randomUUID();

  const accepted: Array<Omit<Question, "id">> = [];
  const rejected: Quiz["rejected"] = [];
  const avoid = [...(options.avoidPrompts ?? [])];

  const take = (raws: RawQuestion[]) => {
    for (const raw of raws) {
      const check = checkQuestion(raw, byId);
      if (!check.ok) {
        rejected.push({ prompt: raw.prompt ?? "", reason: check.reason });
        continue;
      }
      if (!check.question.type || !types.includes(check.question.type)) {
        rejected.push({ prompt: raw.prompt, reason: "question type not asked for" });
        continue;
      }
      if (isDuplicate(check.question.prompt, [...accepted, ...avoid.map((prompt) => ({ prompt }))])) {
        rejected.push({ prompt: raw.prompt, reason: "repeats another question" });
        continue;
      }
      accepted.push(check.question);
    }
  };

  // First pass: every passage, in batches.
  const batches = batchChunks(chunks);
  const totalWords = chunks.reduce((n, c) => n + words(c.text), 0);
  const firstPass = await mapLimit(batches, CALLS_AT_ONCE, (batch) => {
    const share = batch.reduce((n, c) => n + words(c.text), 0) / totalWords;
    const want = Math.max(2, Math.ceil(count * OVERDRAW * share));
    return ask(llm, { chunks: batch, count: want, title: material.title, focus: options.focus, avoidPrompts: avoid, types });
  });
  firstPass.forEach(take);

  // Second pass, once: fill the gap, aimed at passages nothing was written from.
  if (accepted.length < count) {
    const used = new Set(accepted.map((q) => q.sourceId));
    const missing = chunks.filter((c) => !used.has(c.id));
    const target = (missing.length > 0 ? missing : chunks).slice(0, 12);
    take(
      await ask(llm, {
        chunks: target,
        count: Math.ceil((count - accepted.length) * OVERDRAW),
        title: material.title,
        focus: options.focus,
        avoidPrompts: [...avoid, ...accepted.map((q) => q.prompt)],
        types,
      })
    );
  }

  if (accepted.length === 0) throw new QuizError("No question passed the checks. Try a longer or clearer lecture.");

  const topicBySource = options.topicBySource;
  const pool = topicBySource
    ? accepted.map((q) => ({ ...q, topic: topicBySource[q.sourceId] ?? q.topic }))
    : mergeTopics(accepted);
  const picked = pickBalanced(pool, count, chunks);
  const rng = seededRandom(options.seed ?? id);
  const questions: Question[] = balanceAnswerPositions(picked, rng).map((q, i) => ({ ...q, id: `q${i + 1}` }));

  const coverage: Record<string, number> = {};
  for (const q of questions) coverage[q.topic] = (coverage[q.topic] ?? 0) + 1;

  return {
    id,
    title: material.title?.trim() || "Lecture quiz",
    createdAt: new Date().toISOString(),
    questions,
    coverage,
    rejected,
  };
}

export class QuizError extends Error {}

async function ask(llm: LlmClient, input: Parameters<typeof generateUser>[0]): Promise<RawQuestion[]> {
  const answer = await llm.json<{ questions?: RawQuestion[] }>({
    system: GENERATE_SYSTEM,
    user: generateUser(input),
    schema: QUESTIONS_SCHEMA as unknown as Record<string, unknown>,
    schemaName: "lecture_questions",
    temperature: 0.7,
  });
  return Array.isArray(answer?.questions) ? answer.questions : [];
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

function batchChunks(chunks: SourceChunk[]): SourceChunk[][] {
  const batches: SourceChunk[][] = [[]];
  let size = 0;
  for (const c of chunks) {
    if (size > 0 && size + words(c.text) > WORDS_PER_CALL) {
      batches.push([]);
      size = 0;
    }
    batches[batches.length - 1]!.push(c);
    size += words(c.text);
  }
  return batches;
}

const DIFFICULTY_SHARE: Record<Difficulty, number> = { recall: 0.4, understand: 0.4, apply: 0.2 };

/**
 * Picks `count` questions, one at a time, each time taking the question that
 * adds most: a topic with few questions, then a passage with none yet, then the
 * difficulty furthest below its share. Ties go to the order the model wrote
 * them in. Short answers are capped at a quarter of the quiz, since they take
 * longest to answer on a phone.
 */
export function pickBalanced<T extends Omit<Question, "id">>(pool: T[], count: number, chunks: SourceChunk[]): T[] {
  const order = new Map(chunks.map((c, i) => [c.id, i]));
  const left = [...pool];
  const picked: T[] = [];
  const maxShort = Math.max(1, Math.floor(count / 4));
  while (picked.length < count && left.length > 0) {
    const perSource = countBy(picked, (q) => q.sourceId);
    const perTopic = countBy(picked, (q) => q.topic);
    const perLevel = countBy(picked, (q) => q.difficulty);
    const shorts = picked.filter((q) => q.type === "short_answer").length;
    let best = -1;
    let bestScore = -Infinity;
    left.forEach((q, i) => {
      if (q.type === "short_answer" && shorts >= maxShort && left.some((o) => o.type !== "short_answer")) return;
      const level = (perLevel.get(q.difficulty) ?? 0) / Math.max(1, picked.length) - (DIFFICULTY_SHARE[q.difficulty] ?? 0.3);
      const score = -3 * (perSource.get(q.sourceId) ?? 0) - 4 * (perTopic.get(q.topic) ?? 0) - level - i * 0.001;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (best < 0) break;
    picked.push(left.splice(best, 1)[0]!);
  }
  // Ask in lecture order, so the quiz follows the lecture.
  return picked.sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0));
}

/**
 * Models tend to put the right option first or second. Shuffle each
 * multiple-choice question's options so the right answer lands on A, B, C
 * and D about equally, which stops students guessing from position.
 */
export function balanceAnswerPositions<T extends Omit<Question, "id">>(questions: T[], rng: () => number): T[] {
  const slots: number[] = [];
  return questions.map((q) => {
    if (q.type !== "multiple_choice" || !q.options || q.answerIndex === undefined) return q;
    if (slots.length === 0) slots.push(...shuffle([0, 1, 2, 3], rng));
    const target = slots.pop()!;
    const right = q.options[q.answerIndex]!;
    const wrong = shuffle(
      q.options.filter((_, i) => i !== q.answerIndex),
      rng
    );
    const options = [...wrong];
    options.splice(target, 0, right);
    return { ...q, options, answerIndex: target };
  });
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** A small seeded random generator (mulberry32), so a quiz can be rebuilt the same way. */
export function seededRandom(seed: string): () => number {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const item of items) m.set(key(item), (m.get(key(item)) ?? 0) + 1);
  return m;
}

async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i]!);
      }
    })
  );
  return results;
}
