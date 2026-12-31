# Contributing to Rewind

Thanks for helping. Rewind turns a lecture recording into a practice quiz that is checked against the lecture, and it is built for students on budget phones and weak data. Please keep that in mind: small downloads, few AI calls, plain language.

## Get it running

Needs Node 20 or newer.

```bash
git clone https://github.com/<your-username>/rewind-lecture-quiz.git
cd rewind-lecture-quiz
npm install
npm run dev     # demo mode, no API key needed: open http://localhost:3000
npm test        # all tests run offline with a fake AI client
```

To try live AI, set `OPENROUTER_API_KEY` in your own shell. Never commit a key.

## How to contribute

1. Pick an open issue, or open one describing the change, and comment that you're taking it.
2. Fork the repo and make a branch per issue, for example `fix/12-dark-mode`.
3. Keep the change small and focused. One issue per pull request.
4. Add or update tests for any change in `src/`. `npm test` and `npm run typecheck` must pass.
5. Open a pull request that says what changed, why, and how you tested it. Add a screenshot for UI changes.

## Where things live

- `public/`: the page students use (plain HTML, CSS and JavaScript).
- `src/`: the server and the quiz library (TypeScript, no runtime dependencies).
- `test/`: Vitest tests.
- `docs/architecture.md`: how the pipeline works and why.

## Ground rules

- No new runtime dependencies without discussing it in the issue first.
- Any new AI call needs a reason: prefer rules or caching where they work.
- Every question must stay tied to a passage and a quote from the lecture.
- Be kind in reviews and issues. Everyone here is learning.

## Good first issues

Look for issues labelled `good first issue`. Ideas: new feedback languages (Hausa, Yoruba, Igbo), keyboard and screen reader support on the quiz screen, dark mode, and a printable quiz page.
