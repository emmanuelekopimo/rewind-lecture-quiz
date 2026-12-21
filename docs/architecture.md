# How it works

```mermaid
flowchart TD
    A[Lecture recording, recorded or uploaded in the browser] --> B[AI transcript with a time on every paragraph]
    B --> C[Cut into numbered passages<br/>material.ts]
    C --> D[AI writes more questions than needed,<br/>each tied to a passage with a quote<br/>generate.ts, prompts.ts]
    D --> E{Checks<br/>validate.ts}
    E -- quote not in passage, repeated options,<br/>answer given away, duplicate --> X[Thrown out, with the reason]
    E -- passes --> F[Pick for coverage and difficulty mix,<br/>shuffle options<br/>generate.ts]
    F -- too few passed --> D
    F --> G[Student takes the quiz on their phone<br/>public/]
    G --> H[Marking<br/>mark.ts]
    H -- multiple choice, true or false,<br/>clear short answers --> I[Rules: free, no network]
    H -- short answers the rules can't settle --> J[AI grader with a rubric]
    I --> K[Feedback + Listen again at 12:30]
    J --> K
    K --> L[Topic mastery and Leitner review dates<br/>mastery.ts]
    L --> M[Practice drill on the weakest topics]
    M --> D
```

## Why each step is there

- **Passages with ids.** Every question carries the id of the passage it came from. That is what lets a wrong answer send the student to "Listen again at 12:30" instead of "revise the topic".
- **Quotes that must be found.** The model has to copy a short phrase from its passage as evidence. `evidenceSupport` looks for it word for word, then by content words. A question whose quote isn't in the lecture is thrown out, which catches most made-up facts before a student sees them.
- **Asking for more than needed.** About half again as many questions are requested as the quiz needs, so the checks can be strict without leaving the quiz short. If too few still pass, one more call is made, aimed only at the passages that have no question yet.
- **Picking for coverage.** `pickBalanced` takes questions one at a time, preferring a passage with no question, then a topic with few, then the difficulty furthest below its share (40% recall, 40% understand, 20% apply). Short answers are capped at a quarter of the quiz, since typing on a phone is slow.
- **Shuffled options.** Models put the right answer first far too often. Options are reshuffled with a seeded random generator so A, B, C and D are each right about a quarter of the time.
- **Rules first, AI second.** Multiple choice and true or false never need the AI. A short answer that makes every key point, or says nothing, is marked by rules. Only the unclear ones go to the AI grader, which keeps cost and data use low for students on prepaid data.
- **A guard on the grader.** The student's answer goes to the grader between delimiters, with an instruction to ignore anything in it about marking. Full marks for an answer that shares no key point and almost no words with the model answer is held at half.
- **Mastery that moves sensibly.** Each topic's mastery moves by how surprising the result was (an Elo-style update), with harder questions counting more. Each topic also sits in a Leitner box: doing well pushes it 2, 4, 8 or 16 days out, doing badly brings it back tomorrow.
