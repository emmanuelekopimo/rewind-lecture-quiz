const $ = (id) => document.getElementById(id);
const studentId = localStorage.getItem("lq-student") || `s-${crypto.randomUUID().slice(0, 8)}`;
localStorage.setItem("lq-student", studentId);
let quiz = null;

const show = (id) => ["setup", "quiz", "results"].forEach((s) => ($(s).hidden = s !== id));
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const LETTERS = ["A", "B", "C", "D"];

async function api(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

async function busy(button, work, errorEl) {
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "Working...";
  errorEl.textContent = "";
  try { await work(); } catch (err) { errorEl.textContent = err.message; } finally { button.disabled = false; button.textContent = label; }
}

fetch("/api/health").then((r) => r.json()).then((h) => {
  if (h.demo) { $("mode").hidden = false; $("mode").textContent = "Demo mode: no AI key is set, so only the sample lecture works, using saved questions. The checks, marking and topic tracking all run for real."; }
});

$("sample").onclick = async () => {
  const s = await api("/api/sample");
  $("title").value = s.title;
  $("transcript").value = s.transcript;
};

$("make").onclick = () => busy($("make"), async () => {
  const text = $("transcript").value.trim();
  const looksTimed = /^\s*(\[\d{1,2}:\d{2}|part starting at)/im.test(text);
  quiz = await api("/api/quizzes", {
    title: $("title").value.trim() || undefined,
    ...(looksTimed ? { transcript: text } : { notes: text }),
    count: Number($("count").value),
  });
  renderQuiz();
}, $("setup-error"));

function renderQuiz() {
  $("quiz-title").textContent = quiz.title;
  const topics = Object.keys(quiz.coverage).length;
  $("quiz-meta").textContent = `${quiz.questions.length} questions on ${topics} topics` + (quiz.rejectedCount ? `. ${quiz.rejectedCount} weaker questions were thrown out by the checks.` : ".");
  $("quiz-form").innerHTML = quiz.questions.map((q, i) => `
    <div class="q" id="box-${q.id}">
      <div class="tag">${i + 1} · ${esc(q.topic)} · ${esc(q.difficulty)}</div>
      <p>${esc(q.prompt)}</p>
      ${q.type === "short_answer"
        ? `<textarea name="${q.id}" rows="3" placeholder="Your answer in a sentence or two"></textarea>`
        : q.options.map((o, j) => `<label><input type="radio" name="${q.id}" value="${j}"> ${q.type === "multiple_choice" ? LETTERS[j] + ". " : ""}${esc(o)}</label>`).join("")}
    </div>`).join("");
  show("quiz");
  window.scrollTo(0, 0);
}

$("submit").onclick = () => busy($("submit"), async () => {
  const form = new FormData($("quiz-form"));
  const answers = {};
  for (const q of quiz.questions) {
    const v = form.get(q.id);
    answers[q.id] = q.type === "short_answer" ? (v || "") : v === null ? "" : Number(v);
  }
  const result = await api(`/api/quizzes/${quiz.id}/answers`, { studentId, answers, style: $("style").value });
  renderResults(result, answers);
}, $("quiz-error"));

function renderResults(r, answers) {
  $("percent").textContent = `${r.review.percent}%`;
  $("score-line").textContent = `${r.review.score} out of ${r.review.outOf}`;
  $("revisit").innerHTML = r.review.revisit.length
    ? r.review.revisit.map((x) => `<li><strong>${esc(x.label)}</strong><br><span class="muted">${esc(x.topics.join(", "))}</span></li>`).join("")
    : "<li>Nothing. You got every question right.</li>";
  $("topics").innerHTML = r.mastery.map((m) => `
    <li>${esc(m.topic)} <span class="muted">· next review ${esc(m.dueOn)}</span>
      <div class="bar"><span style="width:${Math.round(m.mastery * 100)}%"></span></div></li>`).join("");
  $("marked").innerHTML = quiz.questions.map((q, i) => {
    const m = r.marks.find((x) => x.questionId === q.id);
    const s = r.solutions[q.id];
    const cls = m.score === 1 ? "right" : m.score > 0 ? "half" : "wrong";
    const yours = q.type === "short_answer" ? answers[q.id] || "(no answer)" : answers[q.id] === "" ? "(no answer)" : q.options[answers[q.id]];
    return `<div class="q ${cls}">
      <div class="tag">${i + 1} · ${esc(q.topic)} · ${m.score} mark${m.score === 1 ? "" : "s"}${m.markedBy === "ai" ? " · marked by AI" : ""}</div>
      <p>${esc(q.prompt)}</p>
      <div class="muted">Your answer: ${esc(yours)}</div>
      <div class="feedback">${esc(m.feedback)}</div>
      ${m.score < 1 ? `<div class="evidence">The lecture said: “${esc(s.evidence)}”</div><span class="chip">${esc(m.reference.label)}</span>` : ""}
    </div>`;
  }).join("");
  show("results");
  window.scrollTo(0, 0);
}

$("drill").onclick = () => busy($("drill"), async () => {
  quiz = await api(`/api/quizzes/${quiz.id}/drill`, { studentId });
  renderQuiz();
}, $("quiz-error"));

$("restart").onclick = () => { quiz = null; show("setup"); };
