# Rewind: lecture quizzes

Turn a recorded lecture into a practice quiz that is checked against the lecture, marked on the spot, and points the student back to the exact minute they missed.

Built for **ForgeHacks December 2026**, AI + Education track.

## The problem

In many Nigerian universities, lectures run for hours in crowded halls, slides are rarely shared and recordings almost never exist. Even when a student records the lecture, nobody has time to listen to a two-hour recording again.

Notes and recordings are not the same as knowing the material. Students read them once and find out what they missed in the exam hall. Generic AI quiz tools make it worse: they ask about things the lecturer never said, give the answer away in the question, and say "wrong" without saying where to look.

## What this does

1. **Takes the lecture itself.** Record in the browser or upload the audio (up to 20 minutes in the demo). The browser shrinks it to 16 kHz mono and cuts it into 3-minute pieces, so it uploads on weak data, and the AI transcribes each piece with timestamps.
2. **Lets the student pick what to practise.** The AI lists the topics the lecture teaches, each tied to the passages that teach it. The student picks some or all of them.
3. **Makes a quiz from those parts of the lecture.** Multiple choice, true or false and short answer questions, written only from the chosen passages.
4. **Checks every question before the student sees it.** Each question must quote the passage it came from. Questions whose quote isn't in the lecture, whose options repeat, or that give the answer away are thrown out.
5. **Marks answers and plays back the moment you missed.** A wrong answer shows what the lecture said, and "Listen again at 12:30" plays the recording from there.
6. **Gives feedback in English, simple English or Nigerian Pidgin.**
7. **Tracks each topic and brings back the weak ones.** Mastery per topic, review dates that spread out as a topic sticks, and a short practice drill on the weakest topics with new questions.

## How AI is used

The AI does the two jobs that need judgement: writing questions from a lecture, and marking short answers that rules can't settle. Everything around it is ordinary code that keeps the AI honest and keeps costs down:

| Step | AI or code | Why |
| --- | --- | --- |
| Shrink audio to 16 kHz mono and cut it into 3-minute pieces | Code, in the browser | Small uploads on costly data |
| Transcribe each piece with times | AI (Gemini via OpenRouter, audio input) | Pieces run side by side, so a 20-minute lecture takes about as long as 3 minutes |
| Cut the lecture into numbered passages with times | Code | So every question can point to a minute in the recording |
| List the lecture's topics, each tied to its passages | AI, then code drops made-up passage ids | The student picks what to practise |
| Write questions, each with a quote from its passage | AI (Gemini via OpenRouter, strict JSON schema) | Needs understanding of the lecture |
| Check quotes, options, repeats and give-aways | Code | Catches made-up facts before a student sees them |
| Pick a balanced set and shuffle options | Code | Coverage of every part, mixed difficulty, no "the answer is always A" |
| Mark multiple choice, true or false, and clear short answers | Code | Free and works on a weak connection |
| Mark unclear short answers against a rubric | AI | Needs judgement of meaning |
| Track mastery and plan reviews | Code | Elo-style update and Leitner boxes |

See [docs/architecture.md](docs/architecture.md) for the full flow and the reason behind each step.

## Try it

Needs Node 20 or newer.

```bash
git clone https://github.com/emmanuelekopimo/rewind-lecture-quiz.git
cd rewind-lecture-quiz
npm install
npm run dev
```

Open http://localhost:3000 and press **Try a sample lecture**.

Without an AI key the server runs in **demo mode**: recording is off, and the ECO 101 sample transcript in `samples/` uses a saved set of topics and questions in the model's own format (three of them flawed on purpose, so you can see the checks throw them out), and short answers are marked by the rules. The checks, picking, marking, mastery and drills all run for real.

To quiz on any lecture with live AI:

```bash
OPENROUTER_API_KEY=your-key npm run dev
# optional: LECTURE_QUIZ_MODEL=google/gemini-3.1-flash-lite
```

Paste a timed transcript (paragraphs starting with times such as `[12:30]`) or the lecture's notes.

## Use it as a library

```ts
import { generateQuiz, markAnswer, updateMastery, OpenRouterClient, chunkMaterial } from "rewind-lecture-quiz";

const llm = new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY! });
const material = { title: "ECO 101: Inflation", transcript };
const quiz = await generateQuiz(material, llm, { count: 10 });

const chunks = new Map(chunkMaterial(material).map((c) => [c.id, c]));
const q = quiz.questions[0]!;
const mark = await markAnswer(q, "B", chunks.get(q.sourceId), { llm, style: "pidgin" });
// mark.reference.label -> "Listen again at 0:40"
```

Any AI provider works: pass an object with a `json(request)` method instead of `OpenRouterClient`.

## API

| Method | Path | Body | Answer |
| --- | --- | --- | --- |
| POST | `/api/transcribe` | One piece of audio as 16 kHz WAV (up to 200 s) | `{ text }` with timestamps |
| POST | `/api/lectures` | `{ title, transcript or notes }` | Topics and timed passages |
| POST | `/api/quizzes` | `{ lectureId, topicIds, count }` or `{ transcript, count }` | The quiz, without answers |
| POST | `/api/quizzes/:id/answers` | `{ studentId, answers: { q1: "B", q2: "..." }, style }` | Marks, solutions, review, mastery |
| POST | `/api/quizzes/:id/drill` | `{ studentId }` | A practice quiz on the weakest topics |
| GET | `/api/students/:id/mastery` | | Mastery and topics due |
| GET | `/api/sample` | | The sample lecture |

## Tests

```bash
npm test
```

47 tests cover cutting transcripts and notes, finding topics, reading WAV pieces, every check, coverage and option shuffling, rule and AI marking (including a grader that is down and an answer that asks for full marks), mastery updates, drills and the HTTP API. The tests use a fake AI client, so they run offline.

## What was built during ForgeHacks

Everything in this repository was written during ForgeHacks December 2026, starting 21 December 2026.

Much of the code was written with an AI coding assistant (Claude Code) and reviewed by Emmanuel Akpan.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limits

- Questions are only as good as the transcript. Noisy halls and strong accents can lead to transcription mistakes, and a question built on a mistaken passage still passes the quote check.
- The quote check catches made-up facts, not every wrong answer key. Every explanation shows what the lecture said, so a student can check a doubtful answer.
- Demo mode stores quizzes and mastery in memory, so they are gone when the server restarts. A real deployment would plug in a database.
- Students should get the lecturer's permission before recording a lecture.

## Licence

MIT. See [LICENSE](LICENSE).
