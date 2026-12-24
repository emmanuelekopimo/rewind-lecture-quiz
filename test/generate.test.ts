import { describe, expect, it } from "vitest";
import { balanceAnswerPositions, generateQuiz, seededRandom } from "../src/generate.js";
import { publicQuiz } from "../src/public.js";
import { FakeLlm, SAMPLE_TRANSCRIPT, SAVED } from "./helpers.js";

const material = { title: "ECO 101: Inflation", transcript: SAMPLE_TRANSCRIPT };

describe("generateQuiz", () => {
  it("builds a checked, balanced quiz and records what it threw out", async () => {
    const llm = new FakeLlm([SAVED]);
    const quiz = await generateQuiz(material, llm, { count: 10, seed: "test" });
    expect(quiz.questions).toHaveLength(10);
    expect(quiz.rejected.map((r) => r.reason).sort()).toEqual([
      "quote not found in passage t5",
      "repeats another question",
      "uses all/none of the above",
    ]);
    // Short answers capped at a quarter of the quiz.
    expect(quiz.questions.filter((q) => q.type === "short_answer").length).toBeLessThanOrEqual(2);
    // Questions follow the lecture's order and cover many passages.
    const order = quiz.questions.map((q) => Number(q.sourceId.slice(1)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(quiz.questions.map((q) => q.sourceId)).size).toBeGreaterThanOrEqual(8);
    expect(Object.values(quiz.coverage).reduce((a, b) => a + b, 0)).toBe(10);
  });

  it("sends every passage with its time, and the mix it wants", async () => {
    const llm = new FakeLlm([SAVED]);
    await generateQuiz(material, llm, { count: 6 });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.user).toContain("[t8] (at 10:30)");
    expect(llm.calls[0]!.user).toMatch(/Write 9 questions/);
  });

  it("asks once more, aimed at uncovered passages, when too few pass", async () => {
    const first = { questions: SAVED.questions.slice(0, 2) };
    const llm = new FakeLlm([first, { questions: SAVED.questions.slice(2, 9) }]);
    const quiz = await generateQuiz(material, llm, { count: 6 });
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.user).not.toContain("[t2]");
    expect(llm.calls[1]!.user).toContain("Do not repeat these questions");
    expect(quiz.questions.length).toBe(6);
  });

  it("labels questions with the lecture's own topics and covers each one", async () => {
    const topicBySource: Record<string, string> = {};
    for (let i = 1; i <= 14; i++) topicBySource[`t${i}`] = i <= 5 ? "Causes" : i <= 10 ? "Measuring it" : "Policy";
    const quiz = await generateQuiz(material, new FakeLlm([SAVED]), { count: 5, seed: "test", topicBySource });
    const topics = new Set(quiz.questions.map((q) => q.topic));
    expect([...topics].every((t) => ["Causes", "Measuring it", "Policy"].includes(t))).toBe(true);
    expect(topics.size).toBe(3);
  });

  it("fails clearly when nothing passes or there is no lecture", async () => {
    await expect(generateQuiz(material, new FakeLlm([{ questions: [] }]))).rejects.toThrow(/No question passed/);
    await expect(generateQuiz({ transcript: "  " }, new FakeLlm([SAVED]))).rejects.toThrow(/no notes or transcript/);
  });

  it("keeps only the question types asked for", async () => {
    const quiz = await generateQuiz(material, new FakeLlm([SAVED, { questions: [] }]), { count: 5, types: ["true_false"] });
    expect(quiz.questions.every((q) => q.type === "true_false")).toBe(true);
  });

  it("never sends answers to the phone", async () => {
    const quiz = await generateQuiz(material, new FakeLlm([SAVED]), { count: 5 });
    const text = JSON.stringify(publicQuiz(quiz));
    expect(text).not.toContain("answerIndex");
    expect(text).not.toContain("evidence");
    expect(text).not.toContain("modelAnswer");
  });
});

describe("balanceAnswerPositions", () => {
  it("spreads the right answer over A to D and keeps it right", () => {
    const qs = Array.from({ length: 40 }, (_, i) => ({
      type: "multiple_choice" as const,
      prompt: `q${i}`,
      options: [`right ${i}`, "w1", "w2", "w3"],
      answerIndex: 0,
      explanation: "",
      topic: "t",
      difficulty: "recall" as const,
      sourceId: "t1",
      evidence: "",
    }));
    const out = balanceAnswerPositions(qs, seededRandom("x"));
    const counts = [0, 0, 0, 0];
    out.forEach((q, i) => {
      expect(q.options![q.answerIndex!]).toBe(`right ${i}`);
      counts[q.answerIndex!]! += 1;
    });
    expect(counts).toEqual([10, 10, 10, 10]);
  });
});
