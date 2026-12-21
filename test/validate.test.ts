import { describe, expect, it } from "vitest";
import { chunkTranscript } from "../src/material.js";
import { checkQuestion, isDuplicate, mergeTopics } from "../src/validate.js";
import { SAMPLE_TRANSCRIPT, SAVED } from "./helpers.js";

const chunks = new Map(chunkTranscript(SAMPLE_TRANSCRIPT).map((c) => [c.id, c]));
const good = SAVED.questions[0]!;

describe("checkQuestion", () => {
  it("passes every well-made saved question", () => {
    const results = SAVED.questions.slice(0, 14).map((q) => checkQuestion(q, chunks));
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("throws out a quote that is not in the lecture", () => {
    const r = checkQuestion(SAVED.questions[15]!, chunks);
    expect(r).toEqual({ ok: false, reason: "quote not found in passage t5" });
  });

  it("throws out all of the above", () => {
    expect(checkQuestion(SAVED.questions[14]!, chunks)).toMatchObject({ ok: false, reason: "uses all/none of the above" });
  });

  it("throws out an unknown passage, repeated options and a given-away answer", () => {
    expect(checkQuestion({ ...good, source_id: "t99" }, chunks).ok).toBe(false);
    expect(checkQuestion({ ...good, options: ["a b", "a b", "c d", "e f"] }, chunks)).toMatchObject({ reason: "options repeat" });
    const leak = { ...good, prompt: `True or not: ${good.options[0]}?` };
    expect(checkQuestion(leak, chunks)).toMatchObject({ reason: "question gives the answer away" });
  });

  it("flips a False/True order into True/False", () => {
    const tf = { ...SAVED.questions[1]!, options: ["False", "True"], answer_index: 0 };
    const r = checkQuestion(tf, chunks);
    expect(r.ok && r.question.answerIndex).toBe(1);
  });

  it("needs key points on a short answer", () => {
    expect(checkQuestion({ ...SAVED.questions[2]!, key_points: [] }, chunks)).toMatchObject({ ok: false });
  });
});

describe("isDuplicate and mergeTopics", () => {
  it("spots the same question in other words", () => {
    expect(isDuplicate(SAVED.questions[16]!.prompt, [{ prompt: good.prompt }])).toBe(true);
    expect(isDuplicate("What does V stand for in MV = PT?", [{ prompt: good.prompt }])).toBe(false);
  });

  it("folds topic names that mean the same", () => {
    const merged = mergeTopics([{ topic: "Causes of inflation" }, { topic: "causes of inflation" }, { topic: "Inflation causes" }, { topic: "Hyperinflation" }]);
    expect(merged.map((m) => m.topic)).toEqual(["Causes of inflation", "Causes of inflation", "Causes of inflation", "Hyperinflation"]);
  });
});
