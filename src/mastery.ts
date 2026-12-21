import type { LlmClient } from "./llm.js";
import { generateQuiz } from "./generate.js";
import type { Difficulty, LectureMaterial, MarkResult, Question, Quiz, TopicMastery } from "./types.js";

/** Days until a topic comes back, by Leitner box (1 to 5). */
export const BOX_DAYS = [1, 2, 4, 8, 16] as const;

/** Harder questions say more when answered right, and less when missed. */
const DIFFICULTY_SHIFT: Record<Difficulty, number> = { recall: 0.15, understand: 0, apply: -0.15 };

/**
 * Updates a student's mastery of each topic from one quiz's marks.
 *
 * Mastery is a number from 0 to 1 that moves towards each result by how
 * surprising it was (an Elo-style update): a right answer to a hard question
 * from a weak student moves it a lot, a right answer to an easy recall
 * question from a strong student hardly at all. The step shrinks as attempts
 * grow, so one bad day doesn't erase a month of work.
 *
 * Each topic also sits in a Leitner box. Doing well moves it up a box and
 * further into the future; doing badly sends it back to box 1, due tomorrow.
 */
export function updateMastery(
  current: TopicMastery[],
  quiz: Pick<Quiz, "questions">,
  marks: MarkResult[],
  today: Date = new Date()
): TopicMastery[] {
  const byTopic = new Map(current.map((m) => [m.topic, { ...m }]));
  const questions = new Map(quiz.questions.map((q) => [q.id, q]));
  const topicScores = new Map<string, number[]>();

  for (const mark of marks) {
    const q = questions.get(mark.questionId);
    if (!q) continue;
    const m = byTopic.get(q.topic) ?? { topic: q.topic, mastery: 0.5, attempts: 0, box: 1, dueOn: isoDay(today) };
    const expected = clamp(m.mastery + DIFFICULTY_SHIFT[q.difficulty], 0.05, 0.95);
    const step = Math.max(0.08, 0.35 / (1 + 0.25 * m.attempts));
    m.mastery = round(clamp(m.mastery + step * (mark.score - expected), 0, 1));
    m.attempts += 1;
    byTopic.set(q.topic, m);
    topicScores.set(q.topic, [...(topicScores.get(q.topic) ?? []), mark.score]);
  }

  for (const [topic, scores] of topicScores) {
    const m = byTopic.get(topic)!;
    const average = scores.reduce((a, b) => a + b, 0) / scores.length;
    if (average >= 0.8) m.box = Math.min(5, m.box + 1);
    else if (average < 0.5) m.box = 1;
    m.dueOn = isoDay(addDays(today, BOX_DAYS[m.box - 1]!));
  }

  return [...byTopic.values()].sort((a, b) => a.mastery - b.mastery || a.topic.localeCompare(b.topic));
}

/** Topics to practise now: due for review or below 0.6 mastery, weakest first. */
export function weakTopics(mastery: TopicMastery[], today: Date = new Date()): TopicMastery[] {
  const day = isoDay(today);
  return mastery.filter((m) => m.dueOn <= day || m.mastery < 0.6).sort((a, b) => a.mastery - b.mastery);
}

export interface QuizReview {
  score: number;
  outOf: number;
  percent: number;
  byTopic: Array<{ topic: string; score: number; outOf: number }>;
  /** Places in the lecture to go back to, in lecture order, each once. */
  revisit: Array<{ label: string; startSeconds?: number; sourceId: string; topics: string[] }>;
}

/** The end-of-quiz summary: total, per topic, and where to look again. */
export function reviewQuiz(quiz: Pick<Quiz, "questions">, marks: MarkResult[]): QuizReview {
  const questions = new Map(quiz.questions.map((q) => [q.id, q]));
  const topics = new Map<string, { score: number; outOf: number }>();
  const revisit = new Map<string, QuizReview["revisit"][number]>();
  let score = 0;
  for (const mark of marks) {
    const q = questions.get(mark.questionId);
    if (!q) continue;
    score += mark.score;
    const t = topics.get(q.topic) ?? { score: 0, outOf: 0 };
    t.score += mark.score;
    t.outOf += 1;
    topics.set(q.topic, t);
    if (mark.score < 1) {
      const r = revisit.get(mark.reference.sourceId) ?? { ...mark.reference, topics: [] };
      if (!r.topics.includes(q.topic)) r.topics.push(q.topic);
      revisit.set(mark.reference.sourceId, r);
    }
  }
  const order = (id: string) => quiz.questions.findIndex((q) => q.sourceId === id);
  const outOf = marks.filter((m) => questions.has(m.questionId)).length;
  return {
    score,
    outOf,
    percent: outOf ? Math.round((score / outOf) * 100) : 0,
    byTopic: [...topics.entries()].map(([topic, t]) => ({ topic, ...t })).sort((a, b) => a.score / a.outOf - b.score / b.outOf),
    revisit: [...revisit.values()].sort((a, b) => order(a.sourceId) - order(b.sourceId)),
  };
}

/**
 * A short follow-up quiz on the student's weakest topics, with new
 * questions (the ones already asked are passed as `avoidPrompts`).
 */
export async function buildDrill(
  material: LectureMaterial,
  mastery: TopicMastery[],
  llm: LlmClient,
  seen: Question[] = [],
  today: Date = new Date()
): Promise<Quiz> {
  const weak = weakTopics(mastery, today).slice(0, 3).map((m) => m.topic);
  const quiz = await generateQuiz(material, llm, {
    count: 5,
    focus: weak.length > 0 ? weak : undefined,
    avoidPrompts: seen.map((q) => q.prompt),
  });
  return { ...quiz, title: `${quiz.title}: practice${weak.length ? ` on ${weak.join(", ")}` : ""}` };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 1000) / 1000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
