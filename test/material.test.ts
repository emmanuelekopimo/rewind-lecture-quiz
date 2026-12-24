import { describe, expect, it } from "vitest";
import { chunkNotes, chunkTranscript, notesToMarkdown, referenceFor } from "../src/material.js";
import { SAMPLE_TRANSCRIPT } from "./helpers.js";

describe("chunkTranscript", () => {
  it("keeps each paragraph's time and counts part times from the part's start", () => {
    const chunks = chunkTranscript(SAMPLE_TRANSCRIPT);
    expect(chunks[0]).toMatchObject({ id: "t1", startSeconds: 0 });
    // [0:00] in the part starting at 10:30 is 630 seconds in.
    const quantity = chunks.find((c) => c.text.startsWith("Before the break"));
    expect(quantity?.startSeconds).toBe(630);
    expect(chunks.every((c, i) => i === 0 || c.startSeconds! >= chunks[i - 1]!.startSeconds!)).toBe(true);
  });

  it("joins short paragraphs and lines without a time", () => {
    const long = "word ".repeat(40).trim();
    const chunks = chunkTranscript(`[0:05] Hello.\n[0:10] Today we study supply.\nAnd demand too.\n[1:00] ${long}\n[2:00] ${long}`);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.text).toBe(`Hello. Today we study supply. And demand too. ${long}`);
    expect(chunks[0]!.startSeconds).toBe(5);
    expect(chunks[1]!.startSeconds).toBe(120);
  });

  it("handles hour-long times", () => {
    const [chunk] = chunkTranscript("Part starting at 1:00:00\n[12:30] " + "word ".repeat(40));
    expect(chunk!.startSeconds).toBe(3600 + 750);
  });
});

describe("chunkNotes", () => {
  it("cuts at headings and keeps the heading", () => {
    const md = `## Demand\n\n${"Demand is what buyers want. ".repeat(10)}\n\n## Supply\n\n${"Supply is what sellers offer. ".repeat(10)}`;
    const chunks = chunkNotes(md);
    expect(chunks.map((c) => c.heading)).toEqual(["Demand", "Supply"]);
    expect(referenceFor(chunks[1]!).label).toBe('Read "Supply" in your notes');
  });

  it("reads the Lecture Explainer's JSON notes", () => {
    const json = JSON.stringify({ title: "Inflation", main_content: "### Causes\nDemand-pull and cost-push.", key_terms: "**CPI**: a price index", questions: "1. What is CPI?" });
    const md = notesToMarkdown(json);
    expect(md).toContain("### Causes");
    expect(md).toContain("## Key terms");
    expect(md).not.toContain("What is CPI?");
  });
});

describe("referenceFor", () => {
  it("points a transcript chunk at its time", () => {
    expect(referenceFor({ id: "t3", kind: "transcript", startSeconds: 750, text: "x" }).label).toBe("Listen again at 12:30");
  });
});

describe("splitLongParagraphs", () => {
  it("cuts a long paragraph with one time into timed pieces", () => {
    const sentence = "This is one sentence of the lecture with ten words. ";
    const chunks = chunkTranscript(`[0:01] ${sentence.repeat(30)}\n[2:01] ${sentence.repeat(4)}`);
    expect(chunks.length).toBeGreaterThan(3);
    const times = chunks.map((c) => c.startSeconds!);
    expect(times[0]).toBe(1);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times[times.length - 1]!).toBeGreaterThan(100);
    expect(times[times.length - 1]!).toBeLessThanOrEqual(121);
  });
});
