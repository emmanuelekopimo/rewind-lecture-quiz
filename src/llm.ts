/**
 * The one seam every AI call goes through. Generation and marking take an
 * `LlmClient`, so tests hand in a fake and never touch the network, and an
 * app that already has its own AI gateway (for example one that meters every
 * call per student) can wrap it instead of using the OpenRouter client below.
 */
export interface JsonRequest {
  system: string;
  user: string;
  /** A JSON schema the answer must match. */
  schema: Record<string, unknown>;
  schemaName: string;
  temperature?: number;
}

export interface AudioRequest {
  /** Base64 audio. */
  audio: string;
  format: "wav" | "mp3" | "ogg" | "webm" | "m4a" | "aac" | "flac";
  prompt: string;
}

export interface LlmClient {
  json<T>(request: JsonRequest): Promise<T>;
  /** Plain-text answer about a piece of audio, such as a transcript. */
  audio?(request: AudioRequest): Promise<string>;
}

export interface OpenRouterOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** Milliseconds before a call is given up. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Fast and cheap, and it takes audio as well as text. */
export const DEFAULT_MODEL = "google/gemini-3.1-flash-lite";

export class OpenRouterClient implements LlmClient {
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenRouterOptions) {
    this.model = options.model ?? DEFAULT_MODEL;
    this.baseUrl = options.baseUrl ?? "https://openrouter.ai/api/v1";
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async json<T>(request: JsonRequest): Promise<T> {
    // One retry: a model now and then answers with broken JSON.
    try {
      return await this.once<T>(request);
    } catch (err) {
      if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err;
      return await this.once<T>(request);
    }
  }

  async audio(request: AudioRequest): Promise<string> {
    const call = async () => {
      const body = await this.post({
        model: this.model,
        temperature: 0.2,
        stream: false,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: request.prompt },
              { type: "input_audio", input_audio: { data: request.audio, format: request.format } },
            ],
          },
        ],
      });
      return body.trim();
    };
    try {
      return await call();
    } catch (err) {
      if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err;
      return await call();
    }
  }

  private async post(payload: Record<string, unknown>): Promise<string> {
    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.apiKey}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(this.timeoutMs),
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new HttpError(response.status, await response.text().catch(() => ""));
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("The model sent no answer");
    return content;
  }

  private async once<T>(request: JsonRequest): Promise<T> {
    const content = await this.post({
      model: this.model,
      temperature: request.temperature ?? 0.4,
      stream: false,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: request.schemaName, strict: true, schema: request.schema },
      },
    });
    return JSON.parse(stripFence(content)) as T;
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    body: string
  ) {
    super(`AI request failed with HTTP ${status}: ${body.slice(0, 200)}`);
  }
}

/** Some models wrap JSON in a ```json fence even when asked not to. */
function stripFence(text: string): string {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(text);
  return fenced ? fenced[1]! : text;
}
