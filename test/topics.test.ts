import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chunkTranscript } from "../src/material.js";
import { extractTopics, joinTranscriptParts } from "../src/topics.js";
import { wavSeconds } from "../src/server.js";
import { FakeLlm, SAMPLE_TRANSCRIPT } from "./helpers.js";

const SAVED_TOPICS = JSON.parse(readFileSync(join(import.meta.dirname, "..", "samples", "eco101-inflation.saved-topics.json"), "utf8"));
const chunks = chunkTranscript(SAMPLE_TRANSCRIPT);

describe("extractTopics", () => {
  it("ties each topic to its passages and start time, and covers every passage", async () => {
    const outline = await extractTopics(chunks, new FakeLlm([SAVED_TOPICS]));
    expect(outline.title).toBe("ECO 101: Inflation");
    expect(outline.topics.map((t) => t.id)).toEqual(["topic1", "topic2", "topic3", "topic4", "topic5", "topic6"]);
    expect(outline.topics[1]).toMatchObject({ name: "Measuring inflation (CPI)", startSeconds: 210 });
    const covered = new Set(outline.topics.flatMap((t) => t.sourceIds));
    expect(chunks.every((c) => covered.has(c.id))).toBe(true);
  });

  it("drops made-up passages and falls back to the whole lecture", async () => {
    const outline = await extractTopics(chunks, new FakeLlm([{ title: "", topics: [{ name: "Ghost", summary: "", passage_ids: ["t99"] }] }]), "Lecture");
    expect(outline.topics).toHaveLength(1);
    expect(outline.topics[0]).toMatchObject({ name: "Whole lecture", startSeconds: 0 });
    expect(outline.title).toBe("Lecture");
    const failed = await extractTopics(chunks, new FakeLlm([new Error("down")]));
    expect(failed.topics[0]!.sourceIds).toHaveLength(chunks.length);
  });
});

describe("joinTranscriptParts", () => {
  it("marks where each part starts so times count from the whole recording", () => {
    const text = joinTranscriptParts([
      { startSeconds: 180, text: "[0:10] Second part." },
      { startSeconds: 0, text: "[0:05] First part." },
      { startSeconds: 360, text: "NO_SPEECH" },
    ]);
    const parsed = chunkTranscript(text);
    expect(parsed.map((c) => c.startSeconds)).toEqual([5]);
    expect(text).toContain("Part starting at 3:00");
    expect(chunkTranscript(text.replace("First part.", "First part. " + "word ".repeat(40)))[1]!.startSeconds).toBe(190);
  });
});

describe("wavSeconds", () => {
  it("reads a WAV header and rejects anything else", () => {
    const data = Buffer.alloc(32000 * 2);
    const head = Buffer.alloc(44);
    head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVE", 8);
    head.write("fmt ", 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(16000, 24); head.writeUInt32LE(32000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
    head.write("data", 36); head.writeUInt32LE(data.length, 40);
    expect(wavSeconds(Buffer.concat([head, data]))).toBe(2);
    expect(wavSeconds(Buffer.from("not audio at all, not even close to a wav header"))).toBeNull();
  });
});
