import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server.js";
import { FakeLlm, SAMPLE_TRANSCRIPT, SAVED } from "./helpers.js";

let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer(createApp({ llm: new FakeLlm([SAVED]) }));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const post = (path: string, body: unknown) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("HTTP API", () => {
  it("makes a quiz, marks it, tracks mastery and builds a drill", async () => {
    const made = await post("/api/quizzes", { title: "ECO 101: Inflation", transcript: SAMPLE_TRANSCRIPT, count: 8 });
    expect(made.status).toBe(201);
    const quiz = (await made.json()) as { id: string; questions: Array<{ id: string; type: string; options?: string[] }>; rejectedCount: number };
    expect(quiz.questions).toHaveLength(8);
    expect(quiz.rejectedCount).toBe(3);

    const answers = Object.fromEntries(quiz.questions.map((q) => [q.id, q.type === "short_answer" ? "no idea" : 0]));
    const marked = await post(`/api/quizzes/${quiz.id}/answers`, { studentId: "ada-1", answers, style: "simple" });
    expect(marked.status).toBe(200);
    const result = (await marked.json()) as { review: { outOf: number; revisit: unknown[] }; mastery: unknown[]; marks: Array<{ reference: { label: string } }> };
    expect(result.review.outOf).toBe(8);
    expect(result.marks[0]!.reference.label).toMatch(/^Listen again at/);
    expect(result.mastery.length).toBeGreaterThan(0);

    const m = await fetch(`${base}/api/students/ada-1/mastery`);
    expect(((await m.json()) as { mastery: unknown[] }).mastery.length).toBeGreaterThan(0);

    const drill = await post(`/api/quizzes/${quiz.id}/drill`, { studentId: "ada-1" });
    expect(drill.status).toBe(201);
  });

  it("turns a transcript into topics, then quizzes only on the picked topic", async () => {
    const made = await post("/api/lectures", { transcript: SAMPLE_TRANSCRIPT });
    expect(made.status).toBe(201);
    const lecture = (await made.json()) as { id: string; topics: Array<{ id: string }>; passages: unknown[] };
    expect(lecture.passages.length).toBe(14);
    const quiz = await post("/api/quizzes", { lectureId: lecture.id, topicIds: [lecture.topics[0]!.id], count: 5 });
    expect(quiz.status).toBe(201);
    expect((await post("/api/quizzes", { lectureId: "gone", topicIds: [] })).status).toBe(404);
  });

  it("refuses recordings when the server has no audio model", async () => {
    const r = await fetch(base + "/api/transcribe", { method: "POST", body: Buffer.from("RIFF") });
    expect(r.status).toBe(400);
  });

  it("answers clearly on a bad request or an old quiz", async () => {
    expect((await post("/api/quizzes", { transcript: "" })).status).toBe(400);
    expect((await post("/api/quizzes/nope/answers", {})).status).toBe(404);
    const bad = await fetch(base + "/api/quizzes", { method: "POST", body: "not json" });
    expect(bad.status).toBe(400);
  });

  it("serves the sample lecture and refuses paths outside the demo folder", async () => {
    const sample = (await (await fetch(base + "/api/sample")).json()) as { transcript: string };
    expect(sample.transcript).toContain("ECO 101");
    expect((await fetch(base + "/../package.json")).status).toBe(404);
  });
});

describe("keeping AI calls down", () => {
  it("serves a saved sample with no AI call, and reuses an identical quiz", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createHash } = await import("node:crypto");
    const { chunkMaterial } = await import("../src/material.js");
    const dir = await mkdtemp(join(tmpdir(), "sample-"));
    const audio = Buffer.from("pretend mp3 bytes");
    await writeFile(join(dir, "sample.mp3"), audio);
    const chunks = chunkMaterial({ transcript: SAMPLE_TRANSCRIPT });
    const baked = {
      audioSha256: createHash("sha256").update(audio).digest("hex"),
      title: "ECO 101: Inflation",
      transcript: SAMPLE_TRANSCRIPT,
      outline: {
        title: "ECO 101: Inflation",
        topics: [{ id: "topic1", name: "Whole lecture", summary: "All of it.", sourceIds: chunks.map((c) => c.id), startSeconds: 0 }],
      },
    };
    const llm = new FakeLlm([SAVED]);
    const app = createServer(createApp({ llm, sampleRecording: { path: join(dir, "sample.mp3"), format: "mp3", baked } }));
    await new Promise<void>((r) => app.listen(0, r));
    const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const send = (path: string, body: unknown) =>
      fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const made = await send("/api/sample-lecture", {});
      expect(made.status).toBe(201);
      const lecture = (await made.json()) as { id: string; topics: Array<{ id: string; name: string }>; passages: unknown[] };
      expect(lecture.topics[0]!.name).toBe("Whole lecture");
      expect(lecture.passages.length).toBe(14);
      expect(llm.calls).toHaveLength(0);

      const ask = () => send("/api/quizzes", { lectureId: lecture.id, topicIds: ["topic1"], count: 5 });
      expect((await ask()).status).toBe(201);
      const after = llm.calls.length;
      expect(after).toBeGreaterThan(0);
      expect((await ask()).status).toBe(201);
      expect(llm.calls.length).toBe(after);
    } finally {
      app.close();
    }
  });
});
