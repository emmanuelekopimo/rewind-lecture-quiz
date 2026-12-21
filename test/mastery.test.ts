import { describe, expect, it } from "vitest";
import { buildDrill, reviewQuiz, updateMastery, weakTopics } from "../src/mastery.js";
import type { MarkResult, Question } from "../src/types.js";
import { FakeLlm, SAMPLE_TRANSCRIPT, SAVED } from "./helpers.js";

const q = (id: string, topic: string, difficulty: Question["difficulty"], sourceId = "t1"): Question => ({
  id, type: "true_false", prompt: id, options: ["True", "False"], answerIndex: 0, explanation: "", topic, difficulty, sourceId, evidence: "",
});
const mark = (questionId: string, score: number, sourceId = "t1", startSeconds = 0): MarkResult => ({
  questionId, score, correct: score === 1, feedback: "", missedPoints: [], markedBy: "rules",
  reference: { sourceId, startSeconds, label: `Listen again at ${startSeconds}` },
});
const today = new Date("2026-12-22T09:00:00Z");

describe("updateMastery", () => {
  it("raises a topic answered right and sends a missed one back to box 1, due tomorrow", () => {
    const quiz = { questions: [q("a", "CPI", "apply"), q("b", "CPI", "recall"), q("c", "Causes", "recall")] };
    const m = updateMastery([], quiz, [mark("a", 1), mark("b", 1), mark("c", 0)], today);
    const cpi = m.find((x) => x.topic === "CPI")!;
    const causes = m.find((x) => x.topic === "Causes")!;
    expect(cpi.mastery).toBeGreaterThan(0.5);
    expect(cpi.box).toBe(2);
    expect(cpi.dueOn).toBe("2026-12-24");
    expect(causes.mastery).toBeLessThan(0.5);
    expect(causes).toMatchObject({ box: 1, dueOn: "2026-12-23" });
    expect(m[0]!.topic).toBe("Causes");
  });

  it("moves less for an easy question than a hard one", () => {
    const easy = updateMastery([], { questions: [q("a", "T", "recall")] }, [mark("a", 1)], today)[0]!.mastery;
    const hard = updateMastery([], { questions: [q("a", "T", "apply")] }, [mark("a", 1)], today)[0]!.mastery;
    expect(hard).toBeGreaterThan(easy);
  });

  it("lists weak and due topics, weakest first", () => {
    const list = [
      { topic: "A", mastery: 0.9, attempts: 5, box: 4, dueOn: "2027-01-01" },
      { topic: "B", mastery: 0.4, attempts: 2, box: 1, dueOn: "2027-01-01" },
      { topic: "C", mastery: 0.8, attempts: 3, box: 2, dueOn: "2026-12-20" },
    ];
    expect(weakTopics(list, today).map((m) => m.topic)).toEqual(["B", "C"]);
  });
});

describe("reviewQuiz", () => {
  it("totals marks and lists each place to look again once, in lecture order", () => {
    const quiz = { questions: [q("a", "X", "recall", "t1"), q("b", "Y", "recall", "t4"), q("c", "Y", "recall", "t4"), q("d", "Z", "recall", "t6")] };
    const r = reviewQuiz(quiz, [mark("a", 0, "t1", 0), mark("b", 0.5, "t4", 210), mark("c", 0, "t4", 210), mark("d", 1, "t6", 420)]);
    expect(r).toMatchObject({ score: 1.5, outOf: 4, percent: 38 });
    expect(r.revisit.map((x) => x.sourceId)).toEqual(["t1", "t4"]);
    expect(r.byTopic[0]!.topic).toBe("X");
  });
});

describe("buildDrill", () => {
  it("aims new questions at the weakest topics and skips ones already asked", async () => {
    const llm = new FakeLlm([SAVED]);
    const mastery = [{ topic: "Causes of inflation", mastery: 0.3, attempts: 2, box: 1, dueOn: "2026-12-22" }];
    const seen = [{ ...q("x", "Causes of inflation", "recall"), prompt: SAVED.questions[0]!.prompt }];
    const drill = await buildDrill({ title: "ECO 101", transcript: SAMPLE_TRANSCRIPT }, mastery, llm, seen, today);
    expect(llm.calls[0]!.user).toContain("Aim most questions at: Causes of inflation");
    expect(drill.questions).toHaveLength(5);
    expect(drill.questions.some((d) => d.prompt === SAVED.questions[0]!.prompt)).toBe(false);
    expect(drill.title).toContain("practice on Causes of inflation");
  });
});
