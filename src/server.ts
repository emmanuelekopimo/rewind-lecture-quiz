import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize as normalizePath } from "node:path";
import { fileURLToPath } from "node:url";
import { generateQuiz, QuizError } from "./generate.js";
import { chunkMaterial } from "./material.js";
import { markAnswer } from "./mark.js";
import { buildDrill, reviewQuiz, updateMastery, weakTopics } from "./mastery.js";
import { OpenRouterClient, type JsonRequest, type LlmClient } from "./llm.js";
import { TRANSCRIBE_PROMPT } from "./prompts.js";
import { publicQuiz } from "./public.js";
import { MemoryStore, type QuizStore } from "./store.js";
import { extractTopics, type LectureOutline } from "./topics.js";
import { normalize } from "./text.js";
import type { FeedbackStyle, LectureMaterial, QuestionType, Quiz, SourceChunk } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The project root, from src/ (tsx) or dist/src/ (built). */
const ROOT = HERE.endsWith(join("dist", "src")) ? join(HERE, "..", "..") : join(HERE, "..");
const PUBLIC_DIR = join(ROOT, "public");
const SAMPLES_DIR = join(ROOT, "samples");
const MAX_JSON_BYTES = 2 * 1024 * 1024;
/** One piece of a recording: up to about 3 minutes of 16 kHz mono WAV. */
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_PART_SECONDS = 200;
/** The longest recording the demo takes. */
export const MAX_RECORDING_MINUTES = 20;
const STYLES: FeedbackStyle[] = ["standard", "simple", "pidgin"];

/**
 * Demo mode, when no AI key is set: only the sample lecture works. Its
 * topics and questions come from saved answers in the model's own format,
 * and they still go through every check. Short answers are marked by rules.
 */
class ReplayLlm implements LlmClient {
  constructor(private readonly saved: { questions: unknown; topics: unknown }) {}
  async json<T>(request: JsonRequest): Promise<T> {
    if (request.schemaName === "lecture_questions") return this.saved.questions as T;
    if (request.schemaName === "lecture_topics") return this.saved.topics as T;
    throw new QuizError("Demo mode can't do that.");
  }
}

interface StoredLecture {
  id: string;
  material: LectureMaterial;
  chunks: SourceChunk[];
  outline: LectureOutline;
}

export interface AppOptions {
  llm: LlmClient;
  /** Short-answer grader; leave out to mark by rules only. */
  grader?: LlmClient;
  store?: QuizStore;
  demo?: boolean;
  /** In demo mode, the only transcript that may be quizzed on. */
  sampleTranscript?: string;
  /**
   * The sample recording judges and visitors try first. Its transcript and
   * topics are made once and kept (in `baked`, when saved in the repo), so
   * trying the sample costs no AI call.
   */
  sampleRecording?: { path: string; format: "mp3" | "wav"; baked?: BakedSample };
}

/** A sample recording's transcript and topics, saved so they are not made again. */
export interface BakedSample {
  audioSha256: string;
  title: string;
  transcript: string;
  outline: LectureOutline;
}

export function createApp(options: AppOptions) {
  const store = options.store ?? new MemoryStore();
  const lectures = new Map<string, StoredLecture>();
  const quizLimiter = new RateLimiter(20, 60_000);
  const audioLimiter = new RateLimiter(40, 60_000);
  // The same audio or transcript gives the same answer, so the sample lecture
  // (and a student retrying) costs one AI call, not one per visit.
  const transcriptCache = new LruCache<string>(200);
  const outlineCache = new LruCache<LectureOutline>(200);

  const quizCache = new LruCache<Quiz>(300);
  let sample: Promise<BakedSample> | undefined;

  // The sample recording: saved answer if it matches the file, else made once
  // per server start. A failed attempt is forgotten so the next visit retries.
  const loadSample = (): Promise<BakedSample> => {
    const rec = options.sampleRecording;
    if (!rec) return Promise.reject(new BadRequest("There is no sample recording on this server."));
    sample ??= (async () => {
      const audio = await readFile(rec.path);
      const audioSha256 = sha256(audio);
      if (rec.baked?.audioSha256 === audioSha256) return rec.baked;
      if (options.demo || !options.llm.audio) throw new BadRequest("The sample recording needs an AI key on the server.");
      const answer = await options.llm.audio({ audio: audio.toString("base64"), format: rec.format, prompt: TRANSCRIBE_PROMPT });
      const transcript = answer === "NO_SPEECH" ? "" : answer;
      const chunks = chunkMaterial({ transcript });
      if (chunks.length === 0) throw new BadRequest("The sample recording has no speech in it.");
      const outline = await extractTopics(chunks, options.llm, "Sample lecture");
      return { audioSha256, title: outline.title, transcript, outline };
    })();
    sample.catch(() => (sample = undefined));
    return sample;
  };

  const saveLecture = (lecture: StoredLecture) => {
    lectures.set(lecture.id, lecture);
    while (lectures.size > 300) lectures.delete(lectures.keys().next().value!);
  };

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      if (req.method === "GET" && path === "/api/health") {
        return send(res, 200, { ok: true, demo: !!options.demo, maxMinutes: MAX_RECORDING_MINUTES, version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null });
      }

      if (req.method === "GET" && path === "/api/sample") {
        const transcript = await readFile(join(SAMPLES_DIR, "eco101-inflation.transcript.txt"), "utf8");
        return send(res, 200, { title: "ECO 101: Inflation", transcript });
      }

      // The sample recording, already transcribed and split into topics.
      if (req.method === "POST" && path === "/api/sample-lecture") {
        if (!quizLimiter.allow(clientIp(req))) return send(res, 429, { error: "Too many lectures at once. Try again in a minute." });
        const baked = await loadSample();
        const material: LectureMaterial = { title: baked.title, transcript: baked.transcript };
        const chunks = chunkMaterial(material);
        const lecture: StoredLecture = { id: randomUUID(), material, chunks, outline: baked.outline };
        saveLecture(lecture);
        return send(res, 201, {
          id: lecture.id,
          title: baked.title,
          topics: baked.outline.topics,
          passages: chunks.map((c) => ({ id: c.id, startSeconds: c.startSeconds, heading: c.heading, text: c.text })),
        });
      }

      // The sample's saved form, to keep in the repo (samples/sample-lecture.baked.json).
      if (req.method === "GET" && path === "/api/sample-lecture.json") {
        return send(res, 200, await loadSample());
      }

      // One piece of a recording, as 16 kHz mono WAV, cut in the browser.
      if (req.method === "POST" && path === "/api/transcribe") {
        if (options.demo || !options.llm.audio) return send(res, 400, { error: "Recording needs an AI key on the server. Try the sample lecture." });
        if (!audioLimiter.allow(clientIp(req))) return send(res, 429, { error: "Too many recordings at once. Try again in a minute." });
        const audio = await readBody(req, MAX_PART_BYTES, "That piece of the recording is too large.");
        const seconds = wavSeconds(audio);
        if (seconds === null) throw new BadRequest("Send the recording as WAV audio.");
        if (seconds > MAX_PART_SECONDS) throw new BadRequest("That piece of the recording is too long.");
        const key = sha256(audio);
        let text = transcriptCache.get(key);
        if (text === undefined) {
          const answer = await options.llm.audio({ audio: audio.toString("base64"), format: "wav", prompt: TRANSCRIBE_PROMPT });
          text = answer === "NO_SPEECH" ? "" : answer;
          transcriptCache.set(key, text);
        }
        return send(res, 200, { text });
      }

      // A lecture's transcript or notes in, its topics out.
      if (req.method === "POST" && path === "/api/lectures") {
        if (!quizLimiter.allow(clientIp(req))) return send(res, 429, { error: "Too many lectures at once. Try again in a minute." });
        const body = await readJson(req);
        const material = toMaterial(body);
        if (options.demo && !isSample(material, options.sampleTranscript)) {
          throw new BadRequest("This demo has no AI key, so only the sample lecture works.");
        }
        const chunks = chunkMaterial(material);
        if (chunks.length === 0) throw new BadRequest("We couldn't hear any teaching in that recording.");
        const outlineKey = sha256(Buffer.from(JSON.stringify([material.title ?? "", material.transcript ?? "", material.notes ?? ""])));
        let outline = outlineCache.get(outlineKey);
        if (!outline) {
          outline = await extractTopics(chunks, options.llm, material.title?.trim() || "Your lecture");
          outlineCache.set(outlineKey, outline);
        }
        const lecture: StoredLecture = { id: randomUUID(), material: { ...material, title: material.title?.trim() || outline.title }, chunks, outline };
        saveLecture(lecture);
        return send(res, 201, {
          id: lecture.id,
          title: lecture.material.title,
          topics: outline.topics,
          passages: chunks.map((c) => ({ id: c.id, startSeconds: c.startSeconds, heading: c.heading, text: c.text })),
        });
      }

      if (req.method === "POST" && path === "/api/quizzes") {
        if (!quizLimiter.allow(clientIp(req))) return send(res, 429, { error: "Too many quizzes at once. Try again in a minute." });
        const body = await readJson(req);
        const types = Array.isArray(body.types) ? (body.types as QuestionType[]) : undefined;
        const count = Number(body.count) || 10;
        let material: LectureMaterial;
        let chunks: SourceChunk[];
        let sourceIds: string[] | undefined;
        let topicBySource: Record<string, string> | undefined;
        if (typeof body.lectureId === "string") {
          const lecture = lectures.get(body.lectureId);
          if (!lecture) return send(res, 404, { error: "That lecture has expired. Add it again." });
          const picked = Array.isArray(body.topicIds) ? (body.topicIds as unknown[]).map(String) : [];
          const topics = lecture.outline.topics.filter((t) => picked.length === 0 || picked.includes(t.id));
          if (topics.length === 0) throw new BadRequest("Pick at least one topic.");
          material = lecture.material;
          chunks = lecture.chunks;
          sourceIds = [...new Set(topics.flatMap((t) => t.sourceIds))];
          topicBySource = {};
          for (const t of lecture.outline.topics) for (const sid of t.sourceIds) topicBySource[sid] = t.name;
        } else {
          material = toMaterial(body);
          if (options.demo && !isSample(material, options.sampleTranscript)) {
            throw new BadRequest("This demo has no AI key, so only the sample lecture works.");
          }
          chunks = chunkMaterial(material);
        }
        // The same lecture, topics and length give the same quiz, so a repeat
        // (often the sample) costs no AI call.
        const quizKey = sha256(Buffer.from(JSON.stringify([material.transcript ?? "", material.notes ?? "", [...(sourceIds ?? [])].sort(), count, types ?? []])));
        let quiz = quizCache.get(quizKey);
        if (!quiz) {
          quiz = await generateQuiz(material, options.llm, { count, types, sourceIds, topicBySource });
          quizCache.set(quizKey, quiz);
        }
        await store.saveQuiz({ quiz, material, chunks });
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
          entry.quiz.questions.map((q) => markAnswer(q, answers[q.id] ?? "", chunks.get(q.sourceId), { llm: options.grader, style }))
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
        if (!quizLimiter.allow(clientIp(req))) return send(res, 429, { error: "Too many quizzes at once. Try again in a minute." });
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
      return send(res, 502, { error: "The AI didn't answer just now. Try again." });
    }
  };
}

class BadRequest extends Error {}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

class LruCache<T> {
  private readonly map = new Map<string, T>();
  constructor(private readonly limit: number) {}
  get(key: string): T | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }
  set(key: string, value: T): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) this.map.delete(this.map.keys().next().value!);
  }
}

function isSample(material: LectureMaterial, sample: string | undefined): boolean {
  return !!sample && !!material.transcript && normalize(material.transcript) === normalize(sample);
}

/** The length of a PCM WAV file in seconds, or null when it isn't one. */
export function wavSeconds(buf: Buffer): number | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") byteRate = buf.readUInt32LE(offset + 16);
    if (id === "data") return byteRate > 0 ? Math.min(size, buf.length - offset - 8) / byteRate : null;
    offset += 8 + size + (size % 2);
  }
  return null;
}

function toMaterial(body: Record<string, unknown>): LectureMaterial {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const notes = body.notes && typeof body.notes === "object" ? JSON.stringify(body.notes) : str(body.notes);
  const material = { title: str(body.title), notes, transcript: str(body.transcript) };
  if (!material.notes?.trim() && !material.transcript?.trim()) throw new BadRequest("Send the lecture's recording, transcript or notes.");
  return material;
}

function cleanId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  return /^[\w-]{1,64}$/.test(id) ? id : "guest";
}

async function readBody(req: IncomingMessage, limit: number, tooBig: string): Promise<Buffer> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > limit) throw new BadRequest(tooBig);
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, MAX_JSON_BYTES, "That lecture is too long to send at once.");
  if (body.length === 0) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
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
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
};

async function serveStatic(res: ServerResponse, path: string): Promise<void> {
  const rel = normalizePath(path === "/" ? "/index.html" : path).replace(/^(\.\.[/\\])+/, "");
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 404, { error: "Not found" });
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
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
  const sampleTranscript = await readFile(join(SAMPLES_DIR, "eco101-inflation.transcript.txt"), "utf8");
  const baked = await readFile(join(SAMPLES_DIR, "sample-lecture.baked.json"), "utf8")
    .then((text) => JSON.parse(text) as BakedSample)
    .catch(() => undefined);
  const sampleRecording = { path: join(PUBLIC_DIR, "samples", "sample-lecture.mp3"), format: "mp3" as const, baked };
  let llm: LlmClient;
  let grader: LlmClient | undefined;
  if (apiKey) {
    llm = new OpenRouterClient({ apiKey, model: process.env.LECTURE_QUIZ_MODEL });
    grader = llm;
  } else {
    const questions = JSON.parse(await readFile(join(SAMPLES_DIR, "eco101-inflation.saved-questions.json"), "utf8"));
    const topics = JSON.parse(await readFile(join(SAMPLES_DIR, "eco101-inflation.saved-topics.json"), "utf8"));
    llm = new ReplayLlm({ questions, topics });
    console.log("No OPENROUTER_API_KEY set: running in demo mode with the sample lecture.");
  }
  createServer(createApp({ llm, grader, demo: !apiKey, sampleTranscript, sampleRecording })).listen(port, () =>
    console.log(`Lecture quiz on http://localhost:${port}`)
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();
