import type { LectureMaterial, MarkResult, Quiz, SourceChunk, TopicMastery } from "./types.js";

export interface StoredQuiz {
  quiz: Quiz;
  material: LectureMaterial;
  chunks: SourceChunk[];
  marks?: MarkResult[];
}

/**
 * Where quizzes and mastery live. The demo keeps them in memory; an app
 * plugs in its own database.
 */
export interface QuizStore {
  saveQuiz(entry: StoredQuiz): Promise<void>;
  getQuiz(id: string): Promise<StoredQuiz | undefined>;
  getMastery(studentId: string): Promise<TopicMastery[]>;
  saveMastery(studentId: string, mastery: TopicMastery[]): Promise<void>;
}

/** In memory, oldest first out once it holds `limit` quizzes. */
export class MemoryStore implements QuizStore {
  private readonly quizzes = new Map<string, StoredQuiz>();
  private readonly mastery = new Map<string, TopicMastery[]>();

  constructor(private readonly limit = 500) {}

  async saveQuiz(entry: StoredQuiz): Promise<void> {
    this.quizzes.delete(entry.quiz.id);
    this.quizzes.set(entry.quiz.id, entry);
    while (this.quizzes.size > this.limit) this.quizzes.delete(this.quizzes.keys().next().value!);
  }

  async getQuiz(id: string): Promise<StoredQuiz | undefined> {
    return this.quizzes.get(id);
  }

  async getMastery(studentId: string): Promise<TopicMastery[]> {
    return this.mastery.get(studentId) ?? [];
  }

  async saveMastery(studentId: string, mastery: TopicMastery[]): Promise<void> {
    this.mastery.set(studentId, mastery);
  }
}
