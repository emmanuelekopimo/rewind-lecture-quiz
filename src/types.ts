/**
 * Shared types. A lecture comes in as notes, a timed transcript, or both,
 * and is cut into numbered source chunks. Every question points back at the
 * chunk it was written from, so a student who gets it wrong can be sent to
 * that exact part of the lecture.
 */

/** One piece of the lecture a question can be written from. */
export interface SourceChunk {
  /** Stable id, such as "t3" (transcript paragraph 3) or "n2" (notes section 2). */
  id: string;
  kind: "transcript" | "notes";
  /** Seconds from the start of the recording, for transcript chunks. */
  startSeconds?: number;
  /** The heading of the notes section, for notes chunks. */
  heading?: string;
  text: string;
}

/** What a student hands in: the Lecture Explainer's notes, its transcript, or both. */
export interface LectureMaterial {
  title?: string;
  /** Structured notes, as markdown sections. */
  notes?: string;
  /**
   * A timed transcript, with each paragraph opening with a time such as
   * [12:30], and optional "Part starting at 1:00:00" lines between parts.
   */
  transcript?: string;
}

export type QuestionType = "multiple_choice" | "true_false" | "short_answer";
export type Difficulty = "recall" | "understand" | "apply";

export interface Question {
  id: string;
  type: QuestionType;
  prompt: string;
  /** Four options for multiple choice, ["True", "False"] for true or false. */
  options?: string[];
  /** The index of the right option, for multiple choice and true or false. */
  answerIndex?: number;
  /** A model answer, for short answer. */
  modelAnswer?: string;
  /** Points a short answer must make to earn full marks. */
  keyPoints?: string[];
  explanation: string;
  topic: string;
  difficulty: Difficulty;
  /** The chunk the question was written from. */
  sourceId: string;
  /** Words copied from that chunk that back the answer. */
  evidence: string;
}

export interface Quiz {
  id: string;
  title: string;
  createdAt: string;
  questions: Question[];
  /** How many questions each topic got, for the coverage view. */
  coverage: Record<string, number>;
  /** Questions the checks threw out, with the reason, for transparency. */
  rejected: Array<{ prompt: string; reason: string }>;
}

/** Where to look again: a time in the recording or a notes section. */
export interface LectureReference {
  sourceId: string;
  label: string;
  startSeconds?: number;
}

export interface MarkResult {
  questionId: string;
  /** 0, 0.5 or 1. */
  score: number;
  correct: boolean;
  feedback: string;
  /** Points the short answer missed, if any. */
  missedPoints: string[];
  reference: LectureReference;
  /** "rules" when marked without AI, "ai" when the AI grader decided. */
  markedBy: "rules" | "ai";
}

export type FeedbackStyle = "standard" | "simple" | "pidgin";

/** A student's mastery of one topic, kept between quizzes. */
export interface TopicMastery {
  topic: string;
  /** 0 to 1, starts at 0.5. */
  mastery: number;
  attempts: number;
  /** Leitner box, 1 to 5. Box 1 comes back the next day. */
  box: number;
  /** ISO date when the topic is next due for review. */
  dueOn: string;
}
