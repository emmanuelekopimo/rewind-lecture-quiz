import type { Question, Quiz } from "./types.js";

export type PublicQuestion = Pick<Question, "id" | "type" | "prompt" | "options" | "topic" | "difficulty">;

/** The quiz as a student's phone receives it: no answers, no explanations. */
export function publicQuiz(quiz: Quiz): Omit<Quiz, "questions" | "rejected"> & { questions: PublicQuestion[]; rejectedCount: number } {
  return {
    id: quiz.id,
    title: quiz.title,
    createdAt: quiz.createdAt,
    coverage: quiz.coverage,
    rejectedCount: quiz.rejected.length,
    questions: quiz.questions.map(({ id, type, prompt, options, topic, difficulty }) => ({ id, type, prompt, options, topic, difficulty })),
  };
}
