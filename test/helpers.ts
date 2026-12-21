import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonRequest, LlmClient } from "../src/llm.js";
import type { RawQuestion } from "../src/prompts.js";

export const SAMPLE_TRANSCRIPT = readFileSync(join(import.meta.dirname, "..", "samples", "eco101-inflation.transcript.txt"), "utf8");
export const SAVED = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "samples", "eco101-inflation.saved-questions.json"), "utf8")
) as { questions: RawQuestion[] };

/** A fake model: answers each call from a list, and records what it was asked. */
export class FakeLlm implements LlmClient {
  calls: JsonRequest[] = [];
  constructor(private readonly answers: Array<unknown | ((r: JsonRequest) => unknown)>) {}
  async json<T>(request: JsonRequest): Promise<T> {
    this.calls.push(request);
    const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
    if (next instanceof Error) throw next;
    return (typeof next === "function" ? (next as (r: JsonRequest) => unknown)(request) : next) as T;
  }
}
