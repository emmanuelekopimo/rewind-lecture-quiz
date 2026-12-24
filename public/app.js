// Rewind: the browser side.
// Audio is decoded and shrunk to 16 kHz mono on this device, cut into
// 3-minute WAV pieces, and only those pieces are sent to be transcribed.
// The original recording stays here for "Listen again".

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clock = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
const icons = () => window.lucide && window.lucide.createIcons();
const LETTERS = ["A", "B", "C", "D"];
const SAMPLE_AUDIO = "/samples/sample-lecture.mp3";
const PART_SECONDS = 180;
const RATE = 16000;

const studentId = localStorage.getItem("lq-student") || `s-${crypto.randomUUID().slice(0, 8)}`;
localStorage.setItem("lq-student", studentId);

const state = {
  health: { demo: false, maxMinutes: 20 },
  lecture: null, // { id, title, topics, passages }
  audioUrl: null,
  selected: new Set(),
  count: 10,
  style: "standard",
  quiz: null,
  answers: {},
  index: 0,
};

// ---------- API ----------
async function api(path, body, raw) {
  const init = body === undefined ? {} : raw
    ? { method: "POST", headers: { "content-type": "audio/wav" }, body }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

fetch("/api/health").then((r) => r.json()).then((h) => {
  state.health = h;
  document.querySelectorAll(".max-min").forEach((el) => (el.textContent = h.maxMinutes));
}).catch(() => {});

// ---------- Navigation ----------
const PANELS = ["add", "working", "topics", "quiz", "results"];
function go(where) {
  const home = where === "home";
  $("home").hidden = !home;
  $("app").hidden = home;
  if (!home) showPanel(where);
  window.scrollTo({ top: 0, behavior: "instant" });
}
function showPanel(id) {
  PANELS.forEach((p) => ($(p).hidden = p !== id));
  const order = ["add", "topics", "quiz", "results"];
  const now = id === "working" ? 0 : order.indexOf(id);
  document.querySelectorAll(".progress-steps li").forEach((li, i) => {
    li.classList.toggle("done", i < now);
    li.classList.toggle("now", i === now);
  });
  icons();
}
document.querySelectorAll("[data-go]").forEach((el) =>
  el.addEventListener("click", (e) => {
    e.preventDefault();
    const target = el.dataset.go;
    if (target === "sample") { go("add"); startSample(); }
    else go(target);
  })
);
document.querySelectorAll("[data-scroll]").forEach((el) =>
  el.addEventListener("click", (e) => {
    e.preventDefault();
    go("home");
    $(el.dataset.scroll).scrollIntoView({ behavior: "smooth" });
  })
);

// ---------- Add: tabs ----------
document.querySelectorAll(".tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".tab-body").forEach((b) => (b.hidden = b.dataset.body !== tab.dataset.tab));
  })
);

// ---------- Working screen ----------
let steps = [];
function work(title, labels) {
  showPanel("working");
  $("work-title").textContent = title;
  steps = labels;
  renderSteps(0);
}
function renderSteps(active, detail) {
  $("work-steps").innerHTML = steps.map((label, i) => {
    const cls = i < active ? "done" : i === active ? "now" : "";
    const icon = i < active ? "circle-check" : i === active ? "loader" : "circle";
    const text = i === active && detail ? `${label} · ${detail}` : label;
    return `<li class="${cls}"><i data-lucide="${icon}"></i>${esc(text)}</li>`;
  }).join("");
  icons();
}

// ---------- Audio: decode, shrink, cut ----------
async function decodeTo16k(blob) {
  const data = await blob.arrayBuffer();
  let buffer;
  try {
    const ctx = new AudioContext({ sampleRate: RATE });
    buffer = await ctx.decodeAudioData(data);
    ctx.close();
  } catch {
    const ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(data);
    ctx.close();
    const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * RATE), RATE);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    buffer = await off.startRendering();
  }
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) mono[i] += ch[i] / buffer.numberOfChannels;
  }
  return { samples: mono, rate: buffer.sampleRate, duration: buffer.duration };
}

function wav(samples, rate) {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); out.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  w(36, "data"); out.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([out], { type: "audio/wav" });
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

async function processAudio(blob, title, label) {
  setAudio(blob, label);
  work("Reading your lecture", ["Preparing the audio on this device", "Transcribing with timestamps", "Finding the topics"]);
  const { samples, rate, duration } = await decodeTo16k(blob);
  const max = state.health.maxMinutes * 60;
  if (duration > max + 5) throw new Error(`That recording is ${clock(duration)} long. This demo takes up to ${state.health.maxMinutes} minutes.`);
  if (duration < 3) throw new Error("That recording is too short to quiz on.");
  const per = PART_SECONDS * rate;
  const parts = [];
  for (let start = 0; start < samples.length; start += per) {
    parts.push({ start: start / rate, blob: wav(samples.subarray(start, Math.min(samples.length, start + per)), rate) });
  }
  let done = 0;
  renderSteps(1, `0 of ${parts.length} parts`);
  const texts = await mapLimit(parts, 3, async (p) => {
    let r;
    try { r = await api("/api/transcribe", p.blob, true); }
    catch { r = await api("/api/transcribe", p.blob, true); }
    done += 1;
    renderSteps(1, `${done} of ${parts.length} parts`);
    return { startSeconds: p.start, text: r.text };
  });
  const transcript = texts
    .filter((t) => t.text && t.text.trim())
    .map((t) => `Part starting at ${clock(t.startSeconds)}\n\n${t.text.trim()}`)
    .join("\n\n");
  if (!transcript) throw new Error("We couldn't hear anyone speaking in that recording.");
  renderSteps(2);
  const lecture = await api("/api/lectures", { title: title || undefined, transcript });
  showTopics(lecture, duration);
}

async function processTranscript(transcript, title) {
  work("Reading your lecture", ["Finding the topics"]);
  const lecture = await api("/api/lectures", { title, transcript });
  showTopics(lecture);
}

async function guarded(fn, errorEl, back = "add") {
  $(errorEl).textContent = "";
  try { await fn(); }
  catch (err) { showPanel(back); $(errorEl).textContent = err.message || "Something went wrong."; }
}

// ---------- Sample ----------
async function startSample() {
  await guarded(async () => {
    if (state.health.demo) {
      const s = await api("/api/sample");
      return processTranscript(s.transcript, s.title);
    }
    // The sample's transcript and topics are kept on the server, so trying it
    // costs no AI call. The recording is still loaded here for "Listen again".
    work("Reading your lecture", ["Loading the recording", "Transcribing with timestamps", "Finding the topics"]);
    const res = await fetch(SAMPLE_AUDIO);
    if (!res.ok) throw new Error("The sample recording isn't available right now.");
    setAudio(await res.blob(), "Sample lecture");
    const duration = await new Promise((resolve) => {
      if (audio.readyState >= 1) return resolve(audio.duration);
      audio.addEventListener("loadedmetadata", () => resolve(audio.duration), { once: true });
      audio.addEventListener("error", () => resolve(undefined), { once: true });
    });
    renderSteps(1);
    const lecture = await api("/api/sample-lecture", {});
    renderSteps(2);
    showTopics(lecture, Number.isFinite(duration) ? duration : undefined);
  }, "add-error");
}
$("use-sample").addEventListener("click", startSample);

// ---------- Upload ----------
$("file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) guarded(() => processAudio(f, $("title").value.trim() || f.name.replace(/\.[^.]+$/, ""), f.name), "add-error");
  e.target.value = "";
});
const drop = $("drop");
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => {
  const f = e.dataTransfer.files[0];
  if (f) guarded(() => processAudio(f, $("title").value.trim() || f.name.replace(/\.[^.]+$/, ""), f.name), "add-error");
});

// ---------- Record ----------
let rec = null;
$("rec-btn").addEventListener("click", async () => {
  if (rec) return rec.stop();
  $("add-error").textContent = "";
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } }); }
  catch { $("add-error").textContent = "Allow the microphone to record a lecture."; return; }
  const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
  const chunks = [];
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const levels = new Uint8Array(analyser.frequencyBinCount);
  const canvas = $("rec-level"), g = canvas.getContext("2d");
  const history = [];
  const started = Date.now();
  const max = state.health.maxMinutes * 60;
  let raf;
  const tick = () => {
    const secs = (Date.now() - started) / 1000;
    $("rec-time").textContent = clock(secs);
    analyser.getByteTimeDomainData(levels);
    let peak = 0;
    for (const v of levels) peak = Math.max(peak, Math.abs(v - 128));
    history.push(peak / 128);
    if (history.length > 75) history.shift();
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "#01b21a";
    history.forEach((v, i) => { const h = Math.max(2, v * canvas.height); g.fillRect(i * 4, (canvas.height - h) / 2, 2.5, h); });
    if (secs >= max) return rec.stop();
    raf = requestAnimationFrame(tick);
  };
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  mr.onstop = () => {
    cancelAnimationFrame(raf);
    stream.getTracks().forEach((t) => t.stop());
    ctx.close();
    rec = null;
    $("rec-btn").classList.remove("on");
    $("rec-btn").innerHTML = '<i data-lucide="mic"></i>';
    $("rec-hint").textContent = "Tap to start recording. Tap again to stop.";
    icons();
    const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
    guarded(() => processAudio(blob, $("title").value.trim(), "Your recording"), "add-error");
  };
  mr.start(1000);
  rec = mr;
  $("rec-btn").classList.add("on");
  $("rec-btn").innerHTML = '<i data-lucide="square"></i>';
  $("rec-hint").textContent = `Recording. It stops by itself at ${state.health.maxMinutes}:00.`;
  icons();
  tick();
});

// ---------- Player ----------
const audio = $("audio");
function setAudio(blob, label) {
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = URL.createObjectURL(blob);
  audio.src = state.audioUrl;
  $("player-title").textContent = label || "Your recording";
  $("player").hidden = false;
}
function playAt(seconds, passageId) {
  if (!state.audioUrl) return showPassage(seconds, passageId);
  audio.currentTime = Math.max(0, (seconds || 0) - 1);
  audio.play();
  $("player").classList.remove("flash");
  void $("player").offsetWidth;
  $("player").classList.add("flash");
}
$("play-btn").addEventListener("click", () => (audio.paused ? audio.play() : audio.pause()));
const syncPlay = () => { $("play-btn").innerHTML = `<i data-lucide="${audio.paused ? "play" : "pause"}"></i>`; icons(); };
audio.addEventListener("play", syncPlay);
audio.addEventListener("pause", syncPlay);
audio.addEventListener("timeupdate", () => {
  if (!audio.duration) return;
  $("seek").value = (audio.currentTime / audio.duration) * 100;
  $("player-time").textContent = `${clock(audio.currentTime)} / ${clock(audio.duration)}`;
});
$("seek").addEventListener("input", (e) => { if (audio.duration) audio.currentTime = (e.target.value / 100) * audio.duration; });

function showPassage(seconds, passageId) {
  const p = state.lecture?.passages.find((x) => x.id === passageId) || state.lecture?.passages.find((x) => x.startSeconds === seconds);
  if (!p) return;
  $("pop-time").textContent = p.startSeconds !== undefined ? `At ${clock(p.startSeconds)} in the lecture` : p.heading || "From your notes";
  $("pop-text").textContent = p.text;
  $("passage-pop").hidden = false;
  icons();
}
$("pop-close").addEventListener("click", () => ($("passage-pop").hidden = true));
$("passage-pop").addEventListener("click", (e) => { if (e.target.id === "passage-pop") $("passage-pop").hidden = true; });
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-at]");
  if (btn) { e.preventDefault(); e.stopPropagation(); playAt(Number(btn.dataset.at), btn.dataset.passage); }
});

// ---------- Topics ----------
function showTopics(lecture, duration) {
  state.lecture = lecture;
  state.selected = new Set(lecture.topics.map((t) => t.id));
  $("lecture-title").textContent = lecture.title;
  const mins = duration ? `${clock(duration)} of audio · ` : "";
  $("lecture-meta").textContent = `${mins}${lecture.topics.length} topics · ${lecture.passages.length} passages with timestamps`;
  renderTopics();
  $("transcript").innerHTML = lecture.passages.map((p) =>
    `<p>${p.startSeconds !== undefined ? `<span class="t" data-at="${p.startSeconds}" data-passage="${p.id}">${clock(p.startSeconds)}</span>` : ""}${esc(p.text)}</p>`).join("");
  showPanel("topics");
}
function renderTopics() {
  const topics = state.lecture.topics;
  $("topic-list").innerHTML = topics.map((t) => `
    <label class="topic ${state.selected.has(t.id) ? "on" : ""}" data-topic="${t.id}">
      <input type="checkbox" ${state.selected.has(t.id) ? "checked" : ""}>
      <span><b>${esc(t.name)}</b><span class="muted">${esc(t.summary)}</span></span>
      ${t.startSeconds !== undefined ? `<button class="time-chip" data-at="${t.startSeconds}" data-passage="${t.sourceIds[0]}"><i data-lucide="play"></i> ${clock(t.startSeconds)}</button>` : ""}
    </label>`).join("");
  $("toggle-all").textContent = state.selected.size === topics.length ? "Clear all" : "Select all";
  $("make-quiz").disabled = state.selected.size === 0;
  icons();
}
$("topic-list").addEventListener("change", (e) => {
  const id = e.target.closest("[data-topic]")?.dataset.topic;
  if (!id) return;
  e.target.checked ? state.selected.add(id) : state.selected.delete(id);
  renderTopics();
});
$("toggle-all").addEventListener("click", () => {
  const all = state.selected.size === state.lecture.topics.length;
  state.selected = new Set(all ? [] : state.lecture.topics.map((t) => t.id));
  renderTopics();
});
function seg(id, key, cast) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $(id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    state[key] = cast ? cast(b.dataset.v) : b.dataset.v;
  });
}
seg("count", "count", Number);
seg("style", "style");

$("make-quiz").addEventListener("click", () => guarded(async () => {
  work("Writing your quiz", ["Writing questions from your lecture", "Checking every question against the lecture", "Picking a balanced set"]);
  const timers = [setTimeout(() => renderSteps(1), 2500), setTimeout(() => renderSteps(2), 6000)];
  try {
    const quiz = await api("/api/quizzes", { lectureId: state.lecture.id, topicIds: [...state.selected], count: state.count });
    startQuiz(quiz);
  } finally { timers.forEach(clearTimeout); }
}, "topics-error", "topics"));

// ---------- Quiz ----------
function startQuiz(quiz) {
  audio.pause();
  state.quiz = quiz;
  state.answers = {};
  state.index = 0;
  $("quiz-checks").textContent = quiz.rejectedCount
    ? `${quiz.rejectedCount} weaker question${quiz.rejectedCount === 1 ? " was" : "s were"} thrown out by the checks before you saw this quiz.`
    : "Every question passed the checks against your lecture.";
  renderQuestion();
  showPanel("quiz");
}
function renderQuestion() {
  const qs = state.quiz.questions, i = state.index, q = qs[i];
  $("quiz-count").textContent = `Question ${i + 1} of ${qs.length}`;
  $("quiz-topic").textContent = q.topic;
  $("quiz-bar").style.width = `${((i + 1) / qs.length) * 100}%`;
  const a = state.answers[q.id];
  $("question").innerHTML = `<div class="qcard">
    <div class="prompt">${esc(q.prompt)}</div>
    ${q.type === "short_answer"
      ? `<textarea id="short" placeholder="Answer in a sentence or two">${esc(a ?? "")}</textarea>`
      : q.options.map((o, j) => `<button class="choice ${a === j ? "on" : ""}" data-choice="${j}">
          <span class="letter">${q.type === "true_false" ? (j === 0 ? "T" : "F") : LETTERS[j]}</span>${esc(o)}</button>`).join("")}
  </div>`;
  $("prev").style.visibility = i === 0 ? "hidden" : "visible";
  $("next").innerHTML = i === qs.length - 1 ? 'Mark my quiz <i data-lucide="check"></i>' : 'Next <i data-lucide="arrow-right"></i>';
  icons();
  $("short")?.addEventListener("input", (e) => (state.answers[q.id] = e.target.value));
}
$("question").addEventListener("click", (e) => {
  const b = e.target.closest("[data-choice]");
  if (!b) return;
  const q = state.quiz.questions[state.index];
  state.answers[q.id] = Number(b.dataset.choice);
  renderQuestion();
});
$("prev").addEventListener("click", () => { state.index = Math.max(0, state.index - 1); renderQuestion(); });
$("next").addEventListener("click", () => {
  if (state.index < state.quiz.questions.length - 1) { state.index += 1; return renderQuestion(); }
  guarded(async () => {
    work("Marking your quiz", ["Marking your answers", "Updating your topics"]);
    const answers = Object.fromEntries(state.quiz.questions.map((q) => [q.id, state.answers[q.id] ?? ""]));
    const r = await api(`/api/quizzes/${state.quiz.id}/answers`, { studentId, answers, style: state.style });
    showResults(r);
  }, "quiz-error", "quiz");
});

// ---------- Results ----------
function showResults(r) {
  const pct = r.review.percent;
  $("percent").textContent = `${pct}%`;
  requestAnimationFrame(() => ($("ring-fill").style.strokeDashoffset = 326.7 * (1 - pct / 100)));
  $("score-line").textContent = pct >= 80 ? "You know this lecture well." : pct >= 50 ? "Good start. A few parts to hear again." : "Let's go back over a few parts.";
  $("score-sub").textContent = `${r.review.score} out of ${r.review.outOf} marks on ${state.quiz.title}.`;
  $("revisit").innerHTML = r.review.revisit.length
    ? r.review.revisit.map((x) => `<li><span>${esc(x.topics.join(", "))}</span>
        <button class="time-chip" data-at="${x.startSeconds ?? 0}" data-passage="${x.sourceId}"><i data-lucide="${state.audioUrl ? "play" : "book-open"}"></i> ${x.startSeconds !== undefined ? clock(x.startSeconds) : "Read"}</button></li>`).join("")
    : "<li>Nothing to go back to. Every answer was right.</li>";
  $("mastery").innerHTML = r.mastery.map((m) => `<li>
      <div class="row"><span>${esc(m.topic)}</span><span class="muted">review ${esc(m.dueOn)}</span></div>
      <div class="bar"><span style="width:${Math.round(m.mastery * 100)}%"></span></div></li>`).join("");
  $("marked").innerHTML = state.quiz.questions.map((q, i) => {
    const m = r.marks.find((x) => x.questionId === q.id);
    const s = r.solutions[q.id];
    const cls = m.score === 1 ? "right" : m.score > 0 ? "half" : "wrong";
    const a = state.answers[q.id];
    const yours = q.type === "short_answer" ? (a || "(no answer)") : a === undefined || a === "" ? "(no answer)" : q.options[a];
    const at = m.reference.startSeconds;
    return `<div class="answer ${cls}">
      <div class="tag"><span class="badge ${cls}">${m.score === 1 ? "Right" : m.score > 0 ? "Half" : "Missed"}</span>${i + 1} · ${esc(q.topic)}${m.markedBy === "ai" ? " · marked by AI" : ""}</div>
      <div class="q">${esc(q.prompt)}</div>
      <div class="yours">Your answer: ${esc(yours)}</div>
      <p class="fb">${esc(m.feedback)}</p>
      ${m.score < 1 ? `<div class="said">“${esc(s.evidence)}”</div>
        <button class="time-chip" data-at="${at ?? 0}" data-passage="${m.reference.sourceId}"><i data-lucide="${state.audioUrl && at !== undefined ? "headphones" : "book-open"}"></i> ${esc(m.reference.label)}</button>` : ""}
    </div>`;
  }).join("");
  showPanel("results");
}
$("drill").addEventListener("click", () => guarded(async () => {
  work("Writing a practice round", ["Finding your weakest topics", "Writing new questions on them"]);
  setTimeout(() => renderSteps(1), 1500);
  const quiz = await api(`/api/quizzes/${state.quiz.id}/drill`, { studentId });
  startQuiz(quiz);
}, "results-error", "results"));
$("new-lecture").addEventListener("click", () => go("add"));

icons();
