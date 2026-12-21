import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize as normalizePath } from "node:path";
import { fileURLToPath } from "node:url";
import { generateQuiz, QuizError } from "./generate.js";
import { chunkMaterial } from "./material.js";
import { markAnswer } from "./mark.js";
import { buildDrill, reviewQuiz, updateMastery, weakTopics } from "./mastery.js";
import { OpenRouterClient, type JsonRequest, type LlmClient } from "./llm.js";
import { publicQuiz } from "./public.js";
import { MemoryStore, type QuizStore } from "./store.js";
import type { FeedbackStyle, LectureMaterial, QuestionType } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The project root, from src/ (tsx) or dist/src/ (built). */
const ROOT = HERE.endsWith(join("dist", "src")) ? join(HERE, "..", "..") : join(HERE, "..");
const PUBLIC_DIR = join(ROOT, "public");
const SAMPLES_DIR = join(ROOT, "samples");
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const STYLES: FeedbackStyle[] = ["standard", "simple", "pidgin"];

/**
 * Demo mode, when no AI key is set: the sample lecture's quiz replays saved
 * questions, which still go through every check, and short answers are
 * marked by the rules alone. Anything else asks for a key.
 */
class ReplayLlm implements LlmClient {
  constructor(private readonly saved: unknown) {}
  async json<T>(request: JsonRequest): Promise<T> {
    if (request.schemaName === "lecture_questions" && request.user.includes("Lecture: ECO 101")) return this.saved as T;
    throw new QuizError("Demo mode only works with the sample lecture. Set OPENROUTER_API_KEY to quiz on your own lecture.");
  }
}

export interface AppOptions {
  llm: LlmClient;
  /** Short-answer grader; leave out to mark by rules only. */
  grader?: LlmClient;
  store?: QuizStore;
  demo?: boolean;
}

export function createApp(options: AppOptions) {
  const store = options.store ?? new MemoryStore();
  const limiter = new RateLimiter(20, 60_000);

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      if (req.method === "GET" && path === "/api/health") return send(res, 200, { ok: true, demo: !!options.demo });

      if (req.method === "GET" && path === "/api/sample") {
        const transcript = await readFile(join(SAMPLES_DIR, "eco101-inflation.transcript.txt"), "utf8");
        return send(res, 200, { title: "ECO 101: Inflation", transcript });
      }

      if (req.method === "POST" && path === "/api/quizzes") {
        if (!limiter.allow(clientIp(req))) return send(res, 429, { error: "Too many quizzes at once. Try again in a minute." });
        const body = await readJson(req);
        const material = toMaterial(body);
        const types = Array.isArray(body.types) ? (body.types as QuestionType[]) : undefined;
        const quiz = await generateQuiz(material, options.llm, { count: Number(body.count) || 10, types });
        await store.saveQuiz({ quiz, material, chunks: chunkMaterial(material) });
        return send(res, 201, publicQuiz(quiz));
      }

      const answersRoute = /^\/api\/quizzes\/([\w-]+)\/answers$/.exec(path);
      if (req.method === "POST" && answersRoute) {
        const entry = await store.getQuiz(answersRoute[1]!);
        if (!entry) return send(res, 404, { error: "That quiz has expired. Make a new one." });
        const body = await readJson(req);
        const studentId = cleanId(body.studentId);
        const style: FeedbackStyle = STYLES.includes(body.style as FeedbackStyle) ? (body.style as FeedbackStyle) : "standard";
        const answers = (body.answers ?? {}) as Record<string, string | number>;
        const chunks = new Map(entry.chunks.map((c) => [c.id, c]));
        const marks = await Promise.all(
          entry.quiz.questions.map((q) =>
            markAnswer(q, answers[q.id] ?? "", chunks.get(q.sourceId), { llm: options.grader, style })
          )
        );
        const mastery = updateMastery(await store.getMastery(studentId), entry.quiz, marks);
        await store.saveMastery(studentId, mastery);
        await store.saveQuiz({ ...entry, marks });
        const solutions = Object.fromEntries(
          entry.quiz.questions.map((q) => [q.id, { answerIndex: q.answerIndex, modelAnswer: q.modelAnswer, explanation: q.explanation, evidence: q.evidence }])
        );
        return send(res, 200, { marks, solutions, review: reviewQuiz(entry.quiz, marks), mastery, weak: weakTopics(mastery) });
      }

      const drillRoute = /^\/api\/quizzes\/([\w-]+)\/drill$/.exec(path);
      if (req.method === "POST" && drillRoute) {
        if (!limiter.allow(clientIp(req))) return send(res, 429, { error: "Too many quizzes at once. Try again in a minute." });
        const entry = await store.getQuiz(drillRoute[1]!);
        if (!entry) return send(res, 404, { error: "That quiz has expired. Make a new one." });
        const body = await readJson(req);
        const mastery = await store.getMastery(cleanId(body.studentId));
        const drill = await buildDrill(entry.material, mastery, options.llm, entry.quiz.questions);
        await store.saveQuiz({ quiz: drill, material: entry.material, chunks: entry.chunks });
        return send(res, 201, publicQuiz(drill));
      }

      const masteryRoute = /^\/api\/students\/([\w-]+)\/mastery$/.exec(path);
      if (req.method === "GET" && masteryRoute) {
        const mastery = await store.getMastery(masteryRoute[1]!);
        return send(res, 200, { mastery, weak: weakTopics(mastery) });
      }

      if (req.method === "GET") return serveStatic(res, path);
      return send(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof QuizError || err instanceof BadRequest) return send(res, 400, { error: err.message });
      console.error(err);
      return send(res, 502, { error: "Couldn't make the quiz just now. Try again." });
    }
  };
}

class BadRequest extends Error {}

function toMaterial(body: Record<string, unknown>): LectureMaterial {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const notes = body.notes && typeof body.notes === "object" ? JSON.stringify(body.notes) : str(body.notes);
  const material = { title: str(body.title), notes, transcript: str(body.transcript) };
  if (!material.notes?.trim() && !material.transcript?.trim()) throw new BadRequest("Send the lecture's notes or transcript.");
  return material;
}

function cleanId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  return /^[\w-]{1,64}$/.test(id) ? id : "guest";
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BadRequest("That lecture is too long to send at once.");
    parts.push(part as Buffer);
  }
  if (parts.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new BadRequest("The request body must be a JSON object.");
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

async function serveStatic(res: ServerResponse, path: string): Promise<void> {
  const rel = normalizePath(path === "/" ? "/index.html" : path).replace(/^(\.\.[/\\])+/, "");
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 404, { error: "Not found" });
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    send(res, 404, { error: "Not found" });
  }
}

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  return (typeof forwarded === "string" ? forwarded.split(",")[0]!.trim() : "") || req.socket.remoteAddress || "unknown";
}

/** A fixed-window limit per client, to keep a public demo's AI bill small. */
class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number
  ) {}
  allow(key: string): boolean {
    const now = Date.now();
    const hit = this.hits.get(key);
    if (!hit || hit.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    hit.count += 1;
    return hit.count <= this.max;
  }
}

async function main() {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const port = Number(process.env.PORT) || 3000;
  let llm: LlmClient;
  let grader: LlmClient | undefined;
  if (apiKey) {
    llm = new OpenRouterClient({ apiKey, model: process.env.LECTURE_QUIZ_MODEL });
    grader = llm;
  } else {
    const saved = JSON.parse(await readFile(join(SAMPLES_DIR, "eco101-inflation.saved-questions.json"), "utf8"));
    llm = new ReplayLlm(saved);
    console.log("No OPENROUTER_API_KEY set: running in demo mode with the sample lecture.");
  }
  createServer(createApp({ llm, grader, demo: !apiKey })).listen(port, () => console.log(`Lecture quiz on http://localhost:${port}`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();
