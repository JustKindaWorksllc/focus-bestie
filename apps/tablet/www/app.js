/* Focus Buddy (was Focus Buddy) v1.4.29 - tablet app for a child.
   Buddy is the avatar's name. Alex is the child.
   Plain JS, no build step, all data in localStorage ("focusBuddy.v1").
   v1.4.8: Sunny avatar = rendered look-C frames (img/sunny_{idle,talking,listening,cheering}.webp); avatar code/CSS only,
      voice + mic code unchanged from v1.4.4.
   v1.4.4: Fix Buddy's PC voice silent on tablet (CapacitorHttp corrupts binary WAV):
     - processSpeakQueue now requests /api/focus/tts?format=b64&text=... (JSON response)
     - On 200: parse JSON {audio, mime}, create Audio from base64 data URI
     - usedPc=true ONLY on audio.onended; onerror/play-reject/missing audio -> deviceSpeak fallback
     - Removed r.blob()/URL.createObjectURL/URL.revokeObjectURL for TTS request
   v1.4.3: Voice & recording improvements:
     - Buddy's voice: always try PC TTS first (up to 3 retries on 202), deviceSpeak only on failure
     - Warm-up: POST /api/focus/tts/warm on app start and Start Focus Session tap
     - Microphone permission requested at startup on tablet
     - recordAudio: silence detection (2.5s after talking), start flow 30s, check-ins 15s
     - Recording errors: recordWithButton resolves {error} on failure, null on Cancel
     - startVoiceFlow on error: speak fallback + openManualPicker
     - Check-ins on error: skip voice, buttons still work
     - Blob instanceof checks before use
   v1.4.2: Fix PC communication:
     - startSession(tasks, due): task name from t.title, deadline time when due set, save sess.due
     - Plan follow-ups append now/due/tasks to multipart; speak planData.say ONCE per reply
     - All /talk POSTs use new body: {name,tasks,current,due,now,heard,ignored,asks}
     - Handle /talk reply: done_task, next, all_done; no postAlert when PC intent=distress
     - ignoredCount++ on no answer, reset to 0 after any answer
   v1.4.1: Fix back button/overlay (jkwBack closes overlays first, Cancel buttons on all overlays),
           Buddy image always rendered (emoji fallback only on error), sync-config.js before native.js.
   v1.4.0: Buddy TALKS to Alex and LISTENS to her:
     - speak() with PC TTS -> TextToSpeech -> speechSynthesis, queued, avatar bounces, big text overlay
     - Start: voice greeting -> recordAudio -> POST /api/focus/plan -> handle need=due/tasks (up to 3) -> start session
     - Offline: speak fallback message -> manual picker
     - Check-ins: POST /api/focus/talk -> speak -> record -> POST /api/focus/checkin -> POST /api/focus/talk
     - Buttons: Done/Not yet/Help send heard to /api/focus/talk (offline: local behavior)
   v1.3.0: two-way PC communication (push state, poll commands)
   v1.2.0: personalization, image avatar, voice/text task input, dynamic check-in, celebration, out-of-time. */
(function(){
"use strict";
const KEY = "focusBuddy.v1";
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const now = () => Date.now();
const fmtTime = ms => { const s = Math.max(0, Math.floor(ms/1000)); const m = Math.floor(s/60); const h = Math.floor(m/60); if(h>0) return h+":"+String(m%60).padStart(2,"0")+":"+String(s%60).padStart(2,"0"); return m+":"+String(s%60).padStart(2,"0"); };
const fmtClock = d => d.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
const fmtDate = d => d.toLocaleDateString([], {month:"short",day:"numeric"});
function localTimeStr() {
  const d = new Date();
  const p = n => String(n).padStart(2,"0");
  return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+"T"+p(d.getHours())+":"+p(d.getMinutes())+":"+p(d.getSeconds());
}

// ---------------------------------------------------------------- state
function fresh() {
  return {
    v: 1,
    session: {
      active: false,
      startedAt: null,
      tasks: [],
      currentTaskId: null,
      taskStartedAt: null,
      lastCheckin: null,
      checkins: [],
      outOfTime: false,
      lastSaid: "",
      scheduledReminders: [],
      ignoredCount: 0,
      checkinCount: 0,
      due: null
    },
    settings: {
      server: "http://localhost:8080",
      password: "",
      childName: "Alex",
      buddyName: "Sunny"
    },
    log: [],
    pendingSync: [],
    connStatus: "unknown",
    lastCommandId: ""
  };
}
function load() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || "null");
    if (j && j.v === 1) {
      j.connStatus = j.connStatus || "unknown";
      j.pendingSync = j.pendingSync || [];
      j.settings = j.settings || {};
      j.settings.childName = j.settings.childName || "Alex";
      j.settings.buddyName = (!j.settings.buddyName || j.settings.buddyName === "Buddy") ? "Sunny" : j.settings.buddyName;
      delete j.settings.checkinInterval;
      j.session = j.session || { active:false, startedAt:null, tasks:[], currentTaskId:null, taskStartedAt:null, lastCheckin:null, checkins:[], outOfTime:false, lastSaid:"", scheduledReminders:[], ignoredCount:0, checkinCount:0, due:null };
      j.session.outOfTime = j.session.outOfTime || false;
      j.session.lastSaid = j.session.lastSaid || "";
      j.session.scheduledReminders = j.session.scheduledReminders || [];
      j.session.ignoredCount = j.session.ignoredCount || 0;
      j.session.checkinCount = j.session.checkinCount || 0;
      j.session.due = j.session.due || null;
      j.session.tasks = (j.session.tasks || []).map(t => {
        if (t.deadline) return t;
        return { id: t.id, name: t.name, deadline: { type: "duration", minutes: Math.round((t.duration || 180) / 60) }, done: !!t.done, startedAt: t.startedAt || null };
      });
      j.lastCommandId = j.lastCommandId || "";
      return j;
    }
  } catch(e) {}
  return fresh();
}
let S = load();
function save() {
  localStorage.setItem(KEY, JSON.stringify(S));
}

// ---------------------------------------------------------------- helpers
function childName() { return S.settings.childName || "Alex"; }
function buddyName() { return S.settings.buddyName || "Sunny"; }

function buddyOutfit() {
  const h = new Date().getHours();
  if (h >= 5 && h < 11) return "morning";
  if (h >= 11 && h < 17) return "afternoon";
  if (h >= 17 && h < 21) return "evening";
  return "night";
}

/* v1.4.8: the avatar is Sunny, look C ("glossy 2.5D") rendered on the local ComfyUI and cleaned up by Grok:
   four transparent WebP frames on one shared canvas (same scale, feet on the same baseline) in www/img.
   The frame is picked by CSS only: idle (default, gentle breathing bob), talking (ONLY while .buddy-talking is on
   <html>, i.e. while the PC voice audio is really playing - set by the existing play hook below, which never calls
   play() itself), listening (.listening or inside the recording overlay), cheering (.hop/.celebrate/.sunny-cheer). */
var SUNNY_FRAMES = ["idle", "talking", "listening", "cheering"];
function buddySVG() {   // name kept for compatibility; returns the frame stack (no SVG any more)
  return '<div class="sunny-stage">' + SUNNY_FRAMES.map(function(f) {
    return '<img class="sunny-f sunny-' + f + '" src="img/sunny_' + f + '.webp" alt="' + (f === "idle" ? esc(buddyName()) : "") + '"' +
      ' draggable="false" decoding="async" onerror="var a=this.closest(\'.buddy-avatar\');if(a)a.classList.add(\'sunny-noimg\')">';
  }).join("") + '</div>';
}

/* Cheering: celebrate() calls this; Sunny shows the cheering frame for ~3.2 s, also on avatars rendered during that
   time (e.g. the home screen re-render or a "great job" overlay right after the last task). */
function sunnyCheer() {
  buddyHTML._cheerUntil = Date.now() + 3200;
  $$(".buddy-avatar").forEach(function(av) { av.classList.add("sunny-cheer"); });
  clearTimeout(sunnyCheer._t);
  sunnyCheer._t = setTimeout(function() { $$(".buddy-avatar.sunny-cheer").forEach(function(av) { av.classList.remove("sunny-cheer"); }); }, 3250);
}

/* Talking hook (same mouth logic as v1.4.6): installed once; adds .buddy-talking on <html> only while an audio
   element is actually playing (the PC voice), .buddy-talking-soft while the device voice speaks. */
function buddyHTML(mood) {
  if (!buddyHTML._hooked) {
    buddyHTML._hooked = true;
    try {
      var origPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function() {
        try {
          var self = this;
          var p = origPlay.apply(this, arguments);
          var onPlaying = function() {
            document.documentElement.classList.add('buddy-talking');
          };
          var onStop = function() {
            document.documentElement.classList.remove('buddy-talking');
            self.removeEventListener('playing', onPlaying);
            self.removeEventListener('ended', onStop);
            self.removeEventListener('pause', onStop);
            self.removeEventListener('error', onStop);
          };
          self.addEventListener('playing', onPlaying);
          self.addEventListener('ended', onStop);
          self.addEventListener('pause', onStop);
          self.addEventListener('error', onStop);
          return p;
        } catch(e) {
          return origPlay.apply(this, arguments);
        }
      };
    } catch(e) {}
    if (window.speechSynthesis && !window.speechSynthesis._jkwWrapped) {
      window.speechSynthesis._jkwWrapped = true;
      var origSpeak = window.speechSynthesis.speak;
      window.speechSynthesis.speak = function(u) {
        try {
          if (u) {
            var onStart = function() { document.documentElement.classList.add('buddy-talking-soft'); };
            var onEnd = function() { document.documentElement.classList.remove('buddy-talking-soft'); u.removeEventListener('start', onStart); u.removeEventListener('end', onEnd); u.removeEventListener('error', onEnd); };
            u.addEventListener('start', onStart);
            u.addEventListener('end', onEnd);
            u.addEventListener('error', onEnd);
          }
        } catch(e) {}
        return origSpeak.apply(this, arguments);
      };
    }
  }
  var cls = mood === "speaking" ? "speaking" : mood === "hop" ? "hop" : mood === "celebrate" ? "celebrate" : mood === "listening" ? "listening" : "";
  if (buddyHTML._cheerUntil && Date.now() < buddyHTML._cheerUntil) cls += " sunny-cheer";
  return '<div class="buddy-wrap">' +
    '<div class="buddy-avatar buddy-sunny sunny-c ' + cls + '" data-avatar="1">' +
    buddySVG() +
    '<span class="buddy-emoji">\u{1F916}</span>' +
    '</div></div>';
}

function taskDeadlineMs(task) {
  if (!task.deadline) return 0;
  if (task.deadline.type === "duration") {
    const start = task.startedAt || now();
    return start + task.deadline.minutes * 60000;
  }
  if (task.deadline.type === "time") {
    const parts = task.deadline.time.split(":");
    const h = parseInt(parts[0]) || 0;
    const m = parseInt(parts[1]) || 0;
    const d = new Date();
    d.setHours(h, m, 0, 0);
    const base = S.session.startedAt || now();
    if (d.getTime() < base - 60000) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return 0;
}

function nearestDeadline() {
  const sess = S.session;
  if (!sess.active) return 0;
  const remaining = sess.tasks.filter(t => !t.done);
  if (!remaining.length) return 0;
  let min = Infinity;
  remaining.forEach(t => {
    if (t.deadline && t.deadline.type === "duration" && !t.startedAt) return;
    const dl = taskDeadlineMs(t);
    if (dl > now() && dl < min) min = dl;
  });
  return min < Infinity ? min : 0;
}
function displayDeadline() {
  return curDueMs();
}
// v1.4.13: nudge plan (owner 2026-12-02 16:10 / 16:12)
function curTask() { const s = S.session; return s.tasks.find(t => t.id === s.currentTaskId) || null; }
function sessionEndMs() {
  const s = S.session;
  if (!s.active) return 0;
  if (s.endAt) return s.endAt;
  const first = s.tasks.find(t => t.deadline && t.deadline.type === "time");
  if (first) return taskDeadlineMs(first);
  return (s.startedAt || now()) + s.tasks.reduce((a, t) => a + ((t.deadline && t.deadline.type === "duration") ? t.deadline.minutes : 30) * 60000, 0);
}
function curDueMs() {
  const s = S.session, cur = curTask();
  if (!s.active || !cur) return 0;
  return sessionEndMs();
}
function nudgePoints(start, end) {
  const B = end - start, mins = B / 60000, pts = [];
  if (mins < 10) { pts.push(0.30 * B, 0.75 * B); }
  else if (mins < 15) { pts.push(0.30 * B, 0.75 * B, B - 60000); }
  else if (mins < 30) { pts.push(0.33 * B, 0.66 * B, B - 60000); }
  else {
    for (let t = 600000; t < B - 60000; t += 600000) { if (B - 60000 - t >= 180000) pts.push(t); }
    pts.push(B - 60000);
  }
  // option B: land each reminder 3 s past a whole minute of time left
  const out = [];
  pts.forEach(p => {
    const k = Math.max(1, Math.round((B - p - 3000) / 60000));
    const q = Math.round(end - (k * 60000 + 3000));
    if (q > start && out.indexOf(q) < 0) out.push(q);
  });
  return out.sort((a, b) => a - b);
}
function planNudges() {
  const s = S.session, cur = curTask();
  if (!s.active || !cur) { s.nudge = null; return; }
  const start = s.taskStartedAt || now();
  const end = curDueMs();
  const phrase = (s.nudge && s.nudge.phrase) || 0;
  s.nudge = { taskId: cur.id, start: start, end: end, points: nudgePoints(start, end).filter(p => p > now()), hasFinal: (end - start) >= 600000, step: 1, prevNudgeAt: 0, lastSpokenAt: 0, askedAt: 0, alerted: false, timesUp: false, timesUpAt: 0, overtime: false, phrase: phrase };
  save();
  queuePreload(nudgeLinesAhead(s.nudge, cur));
  pushState(); // v1.4.29 (e2e 12-14): the parent's Live tab gets the planned reminders right away
}
// v1.4.18 (owner 18:01): render the lines Sunny will say next ahead of time, one at a time while she is quiet, so reminders play on time
const PRELOAD_Q = [];
let preloadBusy = false;
function queuePreload(lines) {
  PRELOAD_Q.length = 0;
  lines.forEach(t => { if (t && !TTS_CACHE[t] && PRELOAD_Q.indexOf(t) < 0) PRELOAD_Q.push(t); });
}
function preloadTick() {
  const s = S.session;
  if (s.active && !s.allQueued && !speaking && !speakQueue.length) { s.allQueued = true; save(); postSessionPrefetch(); }
  if (preloadBusy || !PRELOAD_Q.length || speaking || speakQueue.length) return;
  const text = PRELOAD_Q.shift();
  if (TTS_CACHE[text]) return;
  preloadBusy = true;
  let p;
  try { p = withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/tts?format=b64&text=" + encodeURIComponent(text), { method: "GET" }), 30000); }
  catch (e) { preloadBusy = false; return; }
  p.then(r => r.status === 200 ? r.json() : null)
    .then(j => { if (j && j.audio) TTS_CACHE[text] = j; })
    .catch(() => {})
    .then(() => { preloadBusy = false; });
}
setInterval(preloadTick, 1500);
function nudgeLinesAhead(n, cur) {
  const name = String(cur.name).toLowerCase(), out = [];
  n.points.forEach((p, i) => {
    [n.phrase + i, n.phrase + i - 1].forEach(k => {
      if (k < 0) return;
      out.push(NUDGE_LINES[k % NUDGE_LINES.length].replace("{task}", name).replace("{left}", leftWords(n.end - p)));
    });
  });
  const d = new Date(n.end);
  const clock = fmt12(d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0"));
  out.push("Is " + name + " done?", "Is " + name + " finished? Yes or no?", "Still working on " + name + "?", "It's now " + clock + ". Have you finished " + name + "?", "Great, keep going!",
    "Sorry, I didn't catch that. Still working on " + name + "?", "Sorry, I didn't catch that. Have you finished " + name + "?",
    "Okay, let's get back to " + name + ". You can do it!");
  return out;
}
function sessionLinesAhead() {
  const s = S.session, out = [];
  const left = s.tasks.filter(t => !t.done);
  const end = sessionEndMs();
  let t = now(), phrase = (s.nudge && s.nudge.phrase) || 0, op = doneOpener;
  left.forEach((task, i) => {
    const start = task.id === s.currentTaskId ? (s.taskStartedAt || t) : t;
    const pts = nudgePoints(start, end);
    nudgeLinesAhead({ points: pts, phrase: phrase, end: end }, task).forEach(x => out.push(x));
    // a guess at when she finishes this task (an even share of the time left) - only used to make lines early
    const finish = t + Math.max(0, end - t) / (left.length - i);
    phrase += pts.filter(p => p <= finish).length;
    const rest = left.slice(i + 1);
    if (rest.length) {
      out.push(DONE_OPENERS[op % DONE_OPENERS.length] + " Next up: " + String(rest[0].name).toLowerCase() + ".");
      op++;
    }
    t = finish;
  });
  return out;
}
function postSessionPrefetch() {
  const lines = sessionLinesAhead();
  try {
    withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/tts/prefetch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: lines }) }), 15000).catch(() => {});
  } catch (e) {}
}
const NUDGE_LINES = [
  "{left} left for {task}. You've got this!",
  "Keep going on {task}. {left} to go!",
  "You're doing great. {left} left for {task}.",
  "Quick check: {task}, {left} left. Nice work so far!",
  "Still on {task}? {left} left, keep it up!"
];
function leftWords(ms) {
  if (ms < 30000) return "Less than a minute";
  const m = Math.round(ms / 60000);
  return m === 1 ? "1 minute" : m + " minutes";
}
function nudgeText(n, cur) {
  const line = NUDGE_LINES[n.phrase % NUDGE_LINES.length];
  n.phrase++;
  return line.replace("{task}", String(cur.name).toLowerCase()).replace("{left}", leftWords(n.end - now()));
}
function nudgeEngaged() {
  const s = S.session;
  s.lastInteractAt = now();
  if (s.nudge) { s.nudge.step = 1; s.nudge.askedAt = 0; }
  save();
}
function nudgeQuestion(cur) {
  const n = S.session.nudge;
  n.askedAt = now();
  save();
  speak("Still working on " + String(cur.name).toLowerCase() + "?").then(() => questionListen("still", cur, 0));
  openSheet('<h2>Still working on ' + esc(cur.name) + '?</h2>' +
    '<button class="btn primary big" id="nudge-yes">Yes!</button>' +
    '<button class="btn sec" id="nudge-help" style="margin-top:8px">I need help</button>', (sh) => {
      sh.querySelector("#nudge-yes").onclick = () => { closeSheet(); nudgeEngaged(); };
      sh.querySelector("#nudge-help").onclick = () => {
        closeSheet(); nudgeEngaged();
        postAlert("needs_help", { task: cur.name, child: childName() });
        speak("Okay, I'll let your parents know you need help.");
      };
  });
}
function markCurrentDone() {
  const s = S.session, cur = curTask();
  if (!cur) return;
  cur.done = true;
  const next = s.tasks.find(x => !x.done);
  s.currentTaskId = next ? next.id : null;
  s.taskStartedAt = next ? now() : null;
  if (next) next.startedAt = now();
  if (!next) { finishSession(); return; }
  save(); pushState();
  if (tab === "session") rerender();
}
const DONE_OPENERS = ["Great job!", "Nice work!", "You did it!", "Awesome!"];
let doneOpener = 0;
function taskDoneLine() {
  const next = curTask();
  if (!next) return "";
  const open = DONE_OPENERS[doneOpener % DONE_OPENERS.length];
  doneOpener++;
  return open + " Next up: " + String(next.name).toLowerCase() + ".";
}
function goOvertime() {
  const n = S.session.nudge;
  if (!n || n.overtime) return;
  n.overtime = true;
  save();
  triggerOutOfTime();
}
function timesUpAsk(cur) {
  const n = S.session.nudge;
  n.timesUp = true; n.timesUpAt = now(); save();
  const d = new Date(n.end);
  const clock = fmt12(d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0"));
  speak("It's now " + clock + ". Have you finished " + String(cur.name).toLowerCase() + "?").then(() => questionListen("timesup", cur, 0));
  openSheet('<h2>Have you finished ' + esc(cur.name) + '?</h2>' +
    '<button class="btn primary big" id="tu-yes">Yes, I\'m done!</button>' +
    '<button class="btn sec" id="tu-no" style="margin-top:8px">Not yet</button>', (sh) => {
      sh.querySelector("#tu-yes").onclick = () => { closeSheet(); nudgeEngaged(); markCurrentDone(); };
      sh.querySelector("#tu-no").onclick = () => { closeSheet(); nudgeEngaged(); goOvertime(); };
  });
}
async function listenAnswer(sec) {
  let r = null;
  try { r = await recordWithButton(sec); } catch (e) { return ""; }
  if (r === null) return null;
  if (r.error || !(r instanceof Blob)) return "";
  try {
    const fd = new FormData();
    fd.append("audio", r, "answer.webm");
    fd.append("child", childName());
    const resp = await withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/checkin", { method: "POST", body: fd }), 20000);
    if (resp.ok) { const d = await resp.json(); S.connStatus = "ok"; thinkingOff(); return String(d.transcription || "").toLowerCase(); }
  } catch (e) {}
  thinkingOff();
  return "";
}
function answerKind(txt) {
  const t = " " + String(txt || "").toLowerCase().replace(/[^a-z' ]/g, " ") + " ";
  if (/ (help|stuck|confused) /.test(t)) return "help";
  if (/ not (yet|done|finished|really) /.test(t)) return "no";
  if (/ (done|finished|finish|did it|all done|complete|completed) /.test(t)) return "done";
  if (/ (no|nope|nah) /.test(t)) return "no";
  if (/ (yes|yeah|yep|yup|still|working|sure|ok|okay|uh huh) /.test(t)) return "yes";
  return "";
}
async function questionListen(kind, cur, tries) {
  const n0 = S.session.nudge;
  if (!n0) return;
  const mark = kind === "still" ? n0.askedAt : n0.timesUpAt;
  const btn = kind === "still" ? "#nudge-yes" : "#tu-yes";
  if (!mark || !document.querySelector(btn)) return;
  const txt = await listenAnswer(8);
  if (txt === null) return;
  const n = S.session.nudge;
  const open = n && n === n0 && (kind === "still" ? n.askedAt === mark : (n.timesUp && !n.overtime && n.timesUpAt === mark)) && document.querySelector(btn);
  if (!open) return;
  const a = answerKind(txt);
  const click = sel => { const b = document.querySelector(sel); if (b) b.click(); };
  if (kind === "still") {
    if (a === "help") return click("#nudge-help");
    if (a === "done") { closeSheet(); nudgeEngaged(); markCurrentDone(); return; }
    if (a === "yes") { click("#nudge-yes"); speak("Great, keep going!"); return; }
    if (a === "no") { click("#nudge-yes"); speak("Okay, let's get back to " + String(cur.name).toLowerCase() + ". You can do it!"); return; }
  } else {
    if (a === "done" || a === "yes") return click("#tu-yes");
    if (a === "no") return click("#tu-no");
    if (a === "help") { postAlert("needs_help", { task: cur.name, child: childName() }); return click("#tu-no"); }
  }
  if (tries < 1) {
    await speak(kind === "still" ? "Sorry, I didn't catch that. Still working on " + String(cur.name).toLowerCase() + "?" : "Sorry, I didn't catch that. Have you finished " + String(cur.name).toLowerCase() + "?");
    return questionListen(kind, cur, tries + 1);
  }
}
function nudgeTick() {
  const s = S.session;
  if (!s.active) return;
  const cur = curTask();
  if (!cur) return;
  if (!s.nudge || s.nudge.taskId !== cur.id) planNudges();
  const n = s.nudge;
  if (!n || n.overtime) return;
  const t = now();
  if (n.timesUp) { if (t - n.timesUpAt >= 120000) { closeSheet(); goOvertime(); } return; }
  if (n.askedAt && !n.alerted && t - n.askedAt >= 120000 && !((s.lastInteractAt || 0) > n.askedAt)) {
    n.alerted = true; n.askedAt = 0; n.step = 1; save(); closeSheet();
    postAlert("ignored", { task: cur.name, child: childName() });
  }
  if (t >= n.end) { timesUpAsk(cur); return; }
  if (speaking) return;
  const last = n.points.length ? n.points[n.points.length - 1] : 0;
  if (n.hasFinal && last && t >= last) {
    // the 1-minute warning is always spoken, even right after a tap
    n.points = []; n.prevNudgeAt = t; n.lastSpokenAt = t; n.step = 2; save();
    reminderAsk(n, cur);
    return;
  }
  if (s.lastInteractAt && t - s.lastInteractAt < 90000) return;
  if (n.lastSpokenAt && t - n.lastSpokenAt < 90000) return;
  let next = n.points.length ? n.points[0] : 0;
  if (t - n.start > 0.6 * (n.end - n.start) && n.end - t > 120000) {
    const cap = (n.lastSpokenAt || n.start) + 300000;
    if (!next || cap < next) next = cap;
  }
  if (!next || t < next) return;
  while (n.points.length && n.points[0] <= t) n.points.shift();
  const engaged = !n.prevNudgeAt || (s.lastInteractAt || 0) > n.prevNudgeAt;
  n.prevNudgeAt = t;
  n.lastSpokenAt = t;
  n.step = 2;
  save();
  reminderAsk(n, cur);
}
// v1.4.22 (owner 12-03 14:35): every reminder names the task, encourages, then asks if it is done and listens once
function reminderAsk(n, cur) {
  speak(nudgeSay(n, cur));
  speak("Is " + String(cur.name).toLowerCase() + " done?").then(() => reminderListen(cur));
}
async function reminderListen(cur, again) {
  if (!S.session.active || S.session.currentTaskId !== cur.id) return;
  const txt = await listenAnswer(6);
  if (!txt || !S.session.active || S.session.currentTaskId !== cur.id) return;
  const t = " " + String(txt).toLowerCase().replace(/[^a-z' ]/g, " ") + " ";
  if (/ (help|stuck|confused) /.test(t)) {
    postAlert("needs_help", { task: cur.name, child: childName() });
    speak("Okay, I'll let your parents know you need help.");
    return;
  }
  const notDone = / (not|isn't|isnt|haven't|havent|didn't|didnt) (done|finished|yet|complete|completed) | still | working | almost /.test(t);
  const yes = / (yes|yeah|yep|yup|done|finished|finish|complete|completed) | did it /.test(t);
  const no = / (no|nope|nah|not) /.test(t);
  if (notDone || (no && !yes)) { nudgeEngaged(); speak("Great, keep going!"); return; }
  if (yes && !no) { nudgeEngaged(); markCurrentDone(); return; }
  if (yes && no && !again) {
    speak("Is " + String(cur.name).toLowerCase() + " finished? Yes or no?").then(() => reminderListen(cur, true));
  }
}
document.addEventListener("click", () => { try { if (S.session && S.session.active) S.session.lastInteractAt = now(); } catch (e) {} }, true);
function reminderMs(at) {
  if (typeof at === "number") return at;
  const s = String(at || "");
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) { const d = new Date(); d.setHours(+m[1], +m[2], 0, 0); return d.getTime(); }
  const t = Date.parse(s);
  return isNaN(t) ? 0 : t;
}

function calcCheckinInterval() {
  const sess = S.session;
  if (!sess.active) return 120;
  const remaining = sess.tasks.filter(t => !t.done);
  if (!remaining.length) return 120;
  const dl = displayDeadline();
  if (!dl) return 120;
  const timeLeft = Math.max(0, dl - now());
  const share = timeLeft / remaining.length;
  const interval = Math.floor(share / 3);
  return Math.max(120, Math.min(600, interval));
}

// ---------------------------------------------------------------- UI plumbing
let tab = "home";
const view = $("#view"), modal = $("#modal"), sheet = $("#sheet");
let toastTimer = null;
function toast(t) { const el = $("#toast"); el.textContent = t; el.classList.remove("hidden"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add("hidden"), 3000); }
function openSheet(html, onOpen) { thinkingOff(); sheet.innerHTML = html; modal.classList.remove("hidden"); if (onOpen) onOpen(sheet); }
function closeSheet() { modal.classList.add("hidden"); sheet.innerHTML = ""; }
modal.addEventListener("click", e => { if (e.target === modal) closeSheet(); });

// v1.4.1: jkwBack FIRST checks for overlays
window.jkwBack = () => {
  if (document.getElementById("think-overlay")) { thinkingOff(); return true; }
  const recOv = document.querySelector(".rec-overlay");
  const sayOv = document.querySelector(".buddy-say-overlay");
  if (recOv || sayOv || (speaking && !speakAborted)) {
    if (window.FocusNative) window.FocusNative.stopRecording();
    if (currentAudio) { try { currentAudio.pause(); } catch(e){} currentAudio = null; }
    const TTS = (window.Capacitor && window.Capacitor.Plugins) ? window.Capacitor.Plugins.TextToSpeech : null;
    if (TTS && TTS.stop) { try { TTS.stop(); } catch(e){} }
    if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch(e){} }
    speakQueue.forEach(item => item.resolve());
    speakQueue = [];
    speakAborted = true;
    if (speakAbortResolve) { const fn = speakAbortResolve; speakAbortResolve = null; fn(); }
    startFlowCancelled = true;
    if (recOv) recOv.remove();
    if (sayOv) sayOv.remove();
    removeSpeakOverlay();
    return true;
  }
  if (!modal.classList.contains("hidden")) { closeSheet(); return true; }
  if (tab !== "home") { show("home"); return true; }
  return false;
};

window.__app = { state: () => JSON.parse(JSON.stringify(S)) };
// v1.4.8 (Grok): read-only bridge so keepawake.js (a separate script) can see the session - S lives inside this IIFE,
// so keepawake.js's `typeof S` was always "undefined" and the screen never stayed on. No other behaviour change.
try { if (!("S" in window)) Object.defineProperty(window, "S", { get: function() { return S; }, configurable: true }); } catch (e) {}

// Tabs
$$("#tabs button").forEach(b => b.addEventListener("click", () => show(b.dataset.tab)));
function show(t) {
  tab = t;
  $("#view").classList.toggle("view-session", t === "session");
  $$("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  const titles = { home: "Focus Buddy", session: "Session", log: "Log", settings: "Settings" };
  $("#title").textContent = titles[t] || "Focus Buddy";
  updateConnDot();
  ({ home: renderHome, session: renderSession, log: renderLog, settings: renderSettings })[t]();
}
const rerender = () => show(tab);

function updateConnDot() {
  const el = $("#topinfo");
  if (!el) return;
  const st = S.connStatus;
  const cls = st === "ok" ? "ok" : "off";
  const label = st === "ok" ? "Connected" : st === "off" ? "Offline" : "";
  el.innerHTML = label ? '<span class="conn-dot ' + cls + '"></span>' + esc(label) : "";
}
function updateClock() {
  const el = $("#clock");
  if (!el) return;
  const d = new Date();
  el.textContent = fmt12(d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0"));
}
updateClock();
setInterval(updateClock, 10000);

// ---------------------------------------------------------------- Celebration
function celebrate() {
  const colors = ["#6c5ce7","#00b894","#fdcb6e","#e17055","#0984e3","#fd79a8"];
  const container = document.createElement("div");
  container.className = "celebration";
  for (let i = 0; i < 60; i++) {
    const c = document.createElement("div");
    c.className = "confetti";
    c.style.left = Math.random() * 100 + "%";
    c.style.background = colors[Math.floor(Math.random() * colors.length)];
    c.style.animationDelay = (Math.random() * 1.5) + "s";
    c.style.animationDuration = (2 + Math.random() * 2) + "s";
    c.style.width = (6 + Math.random() * 8) + "px";
    c.style.height = (6 + Math.random() * 8) + "px";
    c.style.borderRadius = Math.random() > 0.5 ? "50%" : "2px";
    container.appendChild(c);
  }
  document.body.appendChild(container);
  setTimeout(() => container.remove(), 5000);
  sunnyCheer();   // v1.4.8: Sunny cheering frame (was a 0.6 s SVG hop)
}

// ---------------------------------------------------------------- Out of time
async function postAlert(type, data) {
  try {
    const body = Object.assign({ type: type, child_name: childName(), time: new Date().toISOString() }, data || {});
    const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (r.ok) { S.connStatus = "ok"; save(); }
  } catch(e) {
    S.connStatus = "off";
    S.pendingSync.push({ type: "alert", alertType: type, time: now(), data: data || {}, error: e.message });
    save();
  }
}

function triggerOutOfTime() {
  if (S.session.outOfTime) return;
  S.session.outOfTime = true;
  const remaining = S.session.tasks.filter(t => !t.done).length;
  S.log.unshift({ time: now(), type: "out_of_time", data: { tasks_remaining: remaining, child: childName() } });
  save();
  postAlert("out_of_time", { tasks_remaining: remaining, session_started: S.session.startedAt });
  if (tab === "session") rerender();
  toast(childName() + ", you're out of time!");
}

// ---------------------------------------------------------------- Push state to PC
function buildStatePayload() {
  const sess = S.session;
  const cur = sess.tasks.find(t => t.id === sess.currentTaskId);
  // v1.4.29 (e2e 12-14): the parent sees the same whole-session end time the tablet says out loud, and which session this is
  const dl = sessionEndMs();
  const timeRemaining = dl ? Math.max(0, Math.floor((dl - now()) / 1000)) : 0;
  return {
    active: sess.active,
    startedAt: sess.startedAt || 0,
    child: childName(),
    tasks: sess.tasks.map(t => ({ id: t.id, name: t.name, done: !!t.done })),
    currentTask: cur ? cur.name : "",
    due: dl ? new Date(dl).toISOString() : "",
    timeRemaining: timeRemaining,
    lastSaid: sess.lastSaid || "",
    reminders: plannedReminders(),
    debug: { v: "1.4.29", nextCheckinAt: sess.nextCheckinAt || null, checkins: sess.checkinCount || 0, lastCheckin: sess.lastCheckin || null, speaking: speaking, queue: speakQueue.length, cancelled: startFlowCancelled, tab: tab, visible: document.visibilityState, at: now() }
  };
}

// v1.4.26 (owner 12-09 07:13): the reminders Sunny has planned, so the parent app can show them and move them
function plannedReminders() {
  const s = S.session, cur = curTask(), out = [];
  if (!s.active) return out;
  const n = s.nudge;
  if (n && cur && n.taskId === cur.id) {
    const last = n.points.length ? n.points[n.points.length - 1] : 0;
    n.points.forEach(p => { if (p > now()) out.push({ at: p, kind: (n.hasFinal && p === last) ? "final" : "nudge", task: cur.name }); });
  }
  (s.scheduledReminders || []).forEach(r => { const at = reminderMs(r.at); if (at > now()) out.push({ at: at, kind: "parent", text: r.message || "" }); });
  return out.sort((a, b) => a.at - b.at);
}

async function pushState() {
  try {
    const payload = buildStatePayload();
    await window.FocusNative.focusFetch(S.settings, "/api/focus/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    S.connStatus = "ok";
    save();
  } catch(e) {
    // Silent failure - offline keeps working
  }
}

// ---------------------------------------------------------------- v1.4.4: speak() with PC TTS (base64 JSON) retry logic
let speakQueue = [];
let speaking = false;
let speakStartedAt = 0;
let speakAborted = false;
let speakAbortResolve = null;
let currentAudio = null;
let startFlowCancelled = false;
const TTS_CACHE = {};
const ACK_LINE = "Ok, got it!";
const START_LINE = "Let me start our focus session.";
// v1.4.18 (owner 18:17, Grok 1+4): Sunny's clip library - generic timer lines kept on the tablet as small mp3s
const LIB = {};
let libDb = null;
function libLines() {
  const out = ["Less than a minute left. You've got this!", "1 minute left. You've got this!"];
  for (let m = 2; m <= 60; m++) out.push(m + " minutes left. You've got this!");
  return out.concat(["Great, keep going!", ACK_LINE, START_LINE]);
}
function libOpen() {
  try {
    const rq = indexedDB.open("sunny-lib", 1);
    rq.onupgradeneeded = () => { rq.result.createObjectStore("clips"); };
    rq.onsuccess = () => {
      const db = rq.result;
      const cur = db.transaction("clips").objectStore("clips").openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { LIB[c.key] = c.value; if (!TTS_CACHE[c.key]) TTS_CACHE[c.key] = c.value; c.continue(); }
        else libDb = db;
      };
    };
  } catch (e) {}
}
function libTick() {
  if (!libDb || preloadBusy || PRELOAD_Q.length || speaking || speakQueue.length) return;
  const text = libLines().find(t => !LIB[t]);
  if (!text) return;
  preloadBusy = true;
  let p;
  try { p = withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/tts?format=mp3b64&prio=low&text=" + encodeURIComponent(text), { method: "GET" }), 30000); }
  catch (e) { preloadBusy = false; return; }
  p.then(r => r.status === 200 ? r.json() : null)
    .then(j => {
      if (!j || !j.audio) return;
      LIB[text] = j;
      if (!TTS_CACHE[text]) TTS_CACHE[text] = j;
      try { libDb.transaction("clips", "readwrite").objectStore("clips").put(j, text); } catch (e) {}
    })
    .catch(() => {})
    .then(() => { preloadBusy = false; });
}
libOpen();
setInterval(libTick, 4000);
function nudgeSay(n, cur) {
  const text = nudgeText(n, cur);
  if (TTS_CACHE[text]) return text;
  const lib = leftWords(n.end - now()) + " left. You've got this!";
  return LIB[lib] ? lib : text;
}
function preloadLine(text) {
  if (TTS_CACHE[text]) return;
  try {
    window.FocusNative.focusFetch(S.settings, "/api/focus/tts?format=b64&text=" + encodeURIComponent(text), { method: "GET" })
      .then(r => r.status === 200 ? r.json() : null)
      .then(j => { if (j && j.audio) TTS_CACHE[text] = j; })
      .catch(() => {});
  } catch (e) {}
}
function ttsFetch(text) {
  const c = TTS_CACHE[text];
  if (c) return Promise.resolve({ status: 200, json: () => Promise.resolve(c) });
  return withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/tts?format=b64&text=" + encodeURIComponent(text), { method: "GET" }), 25000);
}
function withFetchTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}
function fmt12(t) {
  const m = String(t || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(t || "");
  const h = +m[1];
  return ((h % 12) || 12) + ":" + m[2] + " " + (h < 12 ? "AM" : "PM");
}
function joinNames(a) {
  return a.length <= 1 ? (a[0] || "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
}
function repeatLine() {
  const s = S.session;
  const n = s.tasks.filter(t => !t.done).length;
  const ms = sessionEndMs() - now();
  let line = "You have " + (n === 1 ? "1 task" : n + " tasks");
  if (ms > 0) line += " in " + spanWords(ms);
  return line + ".";
}
function spanWords(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return leftWords(ms).toLowerCase();
  const h = Math.floor(m / 60), r = m % 60;
  const hs = h === 1 ? "1 hour" : h + " hours";
  return r ? hs + " and " + (r === 1 ? "1 minute" : r + " minutes") : hs;
}

function speakTimeout(text) {
  return Math.min(20000, 2000 + 90 * (text ? text.length : 0));
}

function withTimeout(promise, ms, onTimeout) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        if (speakAbortResolve === finish) speakAbortResolve = null;
        resolve();
      }
    };
    speakAbortResolve = finish;
    const to = setTimeout(() => {
      if (onTimeout) { try { onTimeout(); } catch(e){} }
      finish();
    }, ms);
    Promise.resolve(promise).then(() => { clearTimeout(to); finish(); }).catch(() => { clearTimeout(to); finish(); });
  });
}

function dismissSpeak() {
  speakAborted = true;
  if (currentAudio) { try { currentAudio.pause(); } catch(e){} currentAudio = null; }
  const TTS = (window.Capacitor && window.Capacitor.Plugins) ? window.Capacitor.Plugins.TextToSpeech : null;
  if (TTS && TTS.stop) { try { TTS.stop(); } catch(e){} }
  if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch(e){} }
  if (speakAbortResolve) { const fn = speakAbortResolve; speakAbortResolve = null; fn(); }
  removeSpeakOverlay();
}

function cancelAllSpeak() {
  speakAborted = true;
  if (currentAudio) { try { currentAudio.pause(); } catch(e){} currentAudio = null; }
  const TTS = (window.Capacitor && window.Capacitor.Plugins) ? window.Capacitor.Plugins.TextToSpeech : null;
  if (TTS && TTS.stop) { try { TTS.stop(); } catch(e){} }
  if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch(e){} }
  if (speakAbortResolve) { const fn = speakAbortResolve; speakAbortResolve = null; fn(); }
  speakQueue.forEach(item => item.resolve());
  speakQueue = [];
  removeSpeakOverlay();
}

function speak(text) {
  return new Promise((resolve) => {
    speakQueue.push({ text: text, resolve: resolve });
    processSpeakQueue();
  });
}

/* v1.4.4: processSpeakQueue - always try PC voice first.
   - GET /api/focus/tts?format=b64&text=<text> up to 3 times.
   - If 202 (still rendering), wait and retry (up to 3 total tries).
   - If 200, parse JSON {audio, mime}, play via base64 data URI.
   - usedPc=true ONLY when audio.onended fires.
   - If audio.onerror, play() rejects, or j.audio missing -> usedPc stays false -> deviceSpeak().
   - If focusFetch throws (PC unreachable) OR all 3 tries returned 202, use deviceSpeak().
   - speakTimeout() is used ONLY for playback, not for the fetch. */
// v1.4.26 (owner 12-09 07:15): a time-left line is worked out again when it is actually spoken, and skipped if one was said in the last 2 minutes
let lastLeftAt = 0;
async function processSpeakQueue() {
  if (speaking || !speakQueue.length) return;
  speaking = true;
  speakStartedAt = now();
  speakAborted = false;
  const item = speakQueue.shift();
  if (/^(Less than a minute|\d+ minutes?) left\. You've got this!$/.test(item.text)) {
    const msLeft = sessionEndMs() - now();
    if (!S.session.active || msLeft <= 0 || (lastLeftAt && now() - lastLeftAt < 120000)) { speaking = false; speakStartedAt = 0; item.resolve(); processSpeakQueue(); return; }
    item.text = leftWords(msLeft) + " left. You've got this!";
    lastLeftAt = now();
  }
  S.session.lastSaid = item.text;
  save();
  showSpeakOverlay(item.text);
  if (item.text !== ACK_LINE) thinkingOff();

  const playbackTimeout = speakTimeout(item.text);

  try {
    let usedPc = false;
    if (!speakAborted) {
      // Try PC TTS up to 3 times
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (speakAborted) break;
        try {
          const r = await ttsFetch(item.text);
          if (r.status === 202) {
            // Still rendering - wait a bit and retry if we have tries left
            if (attempt < 3) {
              await new Promise(res => setTimeout(res, 3000));
            }
            continue;
          }
          if (r.status === 200) {
            if (speakAborted) break;
            const j = await r.json();
            if (!j || !j.audio) {
              // j.audio missing/undefined - treat as PC failure, fall through to deviceSpeak
              break;
            }
            if (speakAborted) break;
            const audio = new Audio("data:" + (j.mime || "audio/wav") + ";base64," + j.audio);
            currentAudio = audio;
            let played = false;
            await withTimeout(new Promise((res) => {
              audio.onplaying = () => { played = true; }; // <--- changed
              audio.onended = () => { res(); };
              audio.onerror = () => { res(); };
              audio.play().catch(() => { res(); });
            }), playbackTimeout, () => {
              try { audio.pause(); } catch(e) {}
            });
            currentAudio = null;
            if (played) {
              usedPc = true;
            }
            break;
          }
          // Other status codes (4xx, 5xx) - treat as PC failure
          break;
        } catch(e) {
          // PC unreachable - fall through to device TTS
          break;
        }
      }
    }
    if (!usedPc && !speakAborted) {
      // owner 18:12: never use the tablet's built-in voice - Sunny's words stay on screen instead
      showSayBubble(item.text);
      await new Promise(r => setTimeout(r, Math.min(playbackTimeout, 4000)));
    }
  } catch(e) {
    if (!speakAborted) {
      await new Promise(r => setTimeout(r, 2500));
    }
  }

  removeSpeakOverlay();
  currentAudio = null;
  speakAborted = false;
  speaking = false;
  item.resolve();
  if (speakQueue.length) processSpeakQueue();
}

async function deviceSpeak(text, timeout) {
  const TTS = (window.Capacitor && window.Capacitor.Plugins) ? window.Capacitor.Plugins.TextToSpeech : null;
  if (TTS) {
    try {
      let voiceName = null;
      try {
        const voices = await TTS.getSupportedVoices();
        const female = (voices || []).find(v => v.name && v.name.toLowerCase().indexOf("female") >= 0);
        if (female) voiceName = female.name;
      } catch(e) {}
      if (speakAborted) return;
      const opts = { text: text, lang: "en-US", rate: 0.9, pitch: 1.1, volume: 1.0 };
      if (voiceName) opts.voice = voiceName;
      await withTimeout(TTS.speak(opts), timeout, () => {});
      return;
    } catch(e) { /* fall through to speechSynthesis */ }
  }

  if (window.speechSynthesis) {
    let voices = window.speechSynthesis.getVoices();
    if (!voices || !voices.length) {
      await new Promise(r => setTimeout(r, 1000));
      if (speakAborted) return;
      voices = window.speechSynthesis.getVoices();
    }
    if (voices && voices.length) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.rate = 0.9;
      u.pitch = 1.1;
      await withTimeout(new Promise((resolve) => {
        u.onend = () => resolve();
        u.onerror = () => resolve();
        window.speechSynthesis.speak(u);
      }), timeout, () => {
        try { window.speechSynthesis.cancel(); } catch(e) {}
      });
      return;
    }
  }

  if (speakAborted) return;
  await new Promise(r => setTimeout(r, Math.min(1500, timeout)));
}

function playChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const nowTime = ctx.currentTime;
    const notes = [
      { freq: 523, dur: 0.18 },
      { freq: 659, dur: 0.18 },
      { freq: 784, dur: 0.18 }
    ];
    let start = nowTime;
    notes.forEach((n, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.setValueAtTime(n.freq, start);
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.25, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + n.dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + n.dur);
      start += n.dur;
    });
  } catch(e) {
    // ignore
  }
}

function showSpeakOverlay(text) {
  removeSpeakOverlay();
  if (!TTS_CACHE[text]) document.documentElement.classList.add("sunny-thinking");
}

function removeSpeakOverlay() {
  document.documentElement.classList.remove("sunny-thinking", "sunny-saying");
  document.querySelectorAll(".buddy-wrap[data-say]").forEach(w => w.removeAttribute("data-say"));
  const el = document.getElementById("speak-overlay");
  if (el) el.remove();
}

function showSayBubble(text) {
  document.documentElement.classList.remove("sunny-thinking");
  document.querySelectorAll(".buddy-wrap").forEach(w => w.setAttribute("data-say", text));
  document.documentElement.classList.add("sunny-saying");
}

// v1.4.28 (owner 12-13 18:21): the screen changes the moment she stops talking. "Got it! Thinking..." covers the
// screen (no buttons to tap again) until Sunny starts her reply, the next listen opens, a sheet opens, or 25 s pass.
let thinkTimer = null;
function thinkingOn() {
  if (thinkTimer) clearTimeout(thinkTimer);
  thinkTimer = setTimeout(thinkingOff, 25000);
  if (document.getElementById("think-overlay")) return;
  const el = document.createElement("div");
  el.className = "think-overlay";
  el.id = "think-overlay";
  el.innerHTML = buddyHTML("idle") + '<div class="think-dots"><span></span><span></span><span></span></div><div class="think-text">Got it! Thinking...</div>';
  document.body.appendChild(el);
}
function thinkingOff() {
  if (thinkTimer) { clearTimeout(thinkTimer); thinkTimer = null; }
  const el = document.getElementById("think-overlay");
  if (el) el.remove();
}


function buddySay(text, duration, onDone) {
  return speak(text).then(() => { if (onDone) onDone(); });
}

// ---------------------------------------------------------------- v1.4.3: Recording overlay with Cancel + error handling
/* v1.4.3: recordWithButton resolves:
   - null on Cancel tap
   - {error: message} when recordAudio rejects (mic denied/not available)
   - Blob on success */
function recordWithButton(maxSec) {
  thinkingOff();
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "rec-overlay";
    overlay.id = "rec-overlay";
    let remaining = maxSec;
    overlay.innerHTML = buddyHTML("idle") +
      '<div class="rec-indicator" style="margin-top:16px"><div class="rec-dot"></div><span>Listening...</span></div>' +
      '<div class="rec-timer" id="rec-timer">' + maxSec + '</div>' +
      '<button class="btn primary big" id="rec-stop-btn" style="margin-top:20px;max-width:300px">I\'m done talking</button>' +
      '<button class="cancel-btn" id="rec-cancel-btn">Cancel</button>';
    document.body.appendChild(overlay);

    let resolved = false;
    const doResolve = (val) => {
      if (resolved) return;
      resolved = true;
      clearInterval(timerId);
      if (window.FocusNative) window.FocusNative.stopRecording();
      if (val instanceof Blob) thinkingOn(); else thinkingOff();
      const el = document.getElementById("rec-overlay");
      if (el) el.remove();
      resolve(val);
    };

    const timerId = setInterval(() => {
      remaining--;
      const tEl = document.getElementById("rec-timer");
      if (tEl) tEl.textContent = Math.max(0, remaining);
      if (remaining <= 0) {
        if (window.FocusNative) window.FocusNative.stopRecording();
      }
    }, 1000);

    const stopBtn = overlay.querySelector("#rec-stop-btn");
    if (stopBtn) {
      stopBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        thinkingOn();
        if (window.FocusNative) window.FocusNative.stopRecording();
      });
    }

    const cancelBtn = overlay.querySelector("#rec-cancel-btn");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        doResolve(null);
      });
    }

    window.FocusNative.recordAudio(maxSec).then(blob => {
      doResolve(blob);
    }).catch(err => {
      // v1.4.3: resolve {error: message} on recording failure
      doResolve({ error: (err && err.message) || "Recording failed" });
    });
  });
}

// ---------------------------------------------------------------- v1.4.3: Warm-up TTS
function warmUpTTS() {
  preloadLine(ACK_LINE); preloadLine(START_LINE);
  try {
    window.FocusNative.focusFetch(S.settings, "/api/focus/tts/warm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: childName() })
    }).catch(() => {});
  } catch(e) { /* ignore */ }
}

// ---------------------------------------------------------------- v1.4.3: Microphone permission at startup
function requestMicPermission() {
  if (!window.FocusNative || !window.FocusNative.isNative()) return;
  try {
    navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
      stream.getTracks().forEach(t => t.stop());
    }).catch(() => {});
  } catch(e) { /* ignore */ }
}

// ---------------------------------------------------------------- v1.4.2: Build /talk body
function buildTalkBody(heard) {
  const sess = S.session;
  return {
    name: childName(),
    tasks: sess.tasks.map(t => ({ id: t.id, title: t.name, done: !!t.done })),
    current: sess.currentTaskId,
    due: sess.due || null,
    now: localTimeStr(),
    heard: heard || "",
    ignored: sess.ignoredCount,
    asks: sess.checkinCount
  };
}

// ---------------------------------------------------------------- v1.4.2: Handle /talk reply
function handleTalkReply(reply) {
  const sess = S.session;
  if (!reply) return false;
  if (!sess.active) return false;

  // Mark done_task
  if (reply.done_task) {
    const t = sess.tasks.find(x => x.id === reply.done_task);
    if (t) t.done = true;
  }

  // v1.4.26 (owner 12-09 07:10): never make a finished task the current one (a late reply can name one she already ticked)
  const curNow = sess.tasks.find(x => x.id === sess.currentTaskId);
  if (reply.next || (curNow && curNow.done)) {
    const want = sess.tasks.find(x => x.id === reply.next && !x.done) || sess.tasks.find(x => !x.done);
    if (want && want.id !== sess.currentTaskId) {
      sess.currentTaskId = want.id;
      sess.taskStartedAt = now();
      if (!want.startedAt) want.startedAt = now();
      if (want.id === reply.next) tickTaskId = want.id;
    }
  }

  // All done
  if (reply.all_done) {
    sess.tasks.forEach(t => { t.done = true; });
    finishSession();
    return true;
  }

  save();
  pushState();
  if (tab === "session") rerender();
  return true;
}

// ---------------------------------------------------------------- v1.4.3: Start flow with 30s recording + error handling
async function startVoiceFlow(routine) {
  startFlowCancelled = false;
  // v1.4.3: warm up TTS on Start Focus Session tap
  warmUpTTS();
  try {
    // 1. Speak greeting
    await speak(routine ? "Okay, " + routine.name + "! What time does it need to be done by?" : "Hi " + childName() + "! What are we working on today?");
    if (startFlowCancelled) return;

    // 2. Record Alex's answer (v1.4.3: 30 seconds)
    const result = await recordWithButton(30);
    if (startFlowCancelled) return;
    if (!result) return; // Cancelled
    if (result && result.error) {
      // v1.4.3: recording error - speak fallback and open manual picker
      await speak("I can't hear you yet. Let's type it together.");
      if (startFlowCancelled) return;
      openManualPicker();
      return;
    }
    // v1.4.3: verify it's a Blob before use
    if (!(result instanceof Blob)) {
      await speak("I can't hear you yet. Let's type it together.");
      if (startFlowCancelled) return;
      openManualPicker();
      return;
    }
    const blob = result;
    speak(ACK_LINE);

    // 3. POST /api/focus/plan (v1.4.2: append "now")
    let planData = null;
    try {
      const formData = new FormData();
      formData.append("audio", blob, "answer.webm");
      formData.append("child", childName());
      formData.append("now", localTimeStr());
      if (routine) formData.append("tasks", JSON.stringify(routine.tasks.map(n => ({ title: n }))));
      const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/plan", {
        method: "POST",
        body: formData
      });
      if (r.ok) {
        planData = await r.json();
        S.connStatus = "ok";
      }
    } catch(e) {
      // Offline
    }

    if (startFlowCancelled) return;

    // 4. Handle plan response
    if (planData) {
      // v1.4.2: speak planData.say ONCE
      const planDone = planData.tasks && planData.tasks.length && planData.need !== "due" && planData.need !== "tasks";
      if (planData.say && !planDone) {
        await speak(planData.say);
        if (startFlowCancelled) return;
      }
      // v1.4.2: need loop - append now/due/tasks, speak reply ONCE per iteration
      if (planData.need === "due" || planData.need === "tasks") {
        let tries = 0;
        while ((planData.need === "due" || planData.need === "tasks") && tries < 3) {
          tries++;
          // v1.4.3: follow-up questions use 30s
          const result2 = await recordWithButton(30);
          if (startFlowCancelled) return;
          if (!result2) return;
          if (result2 && result2.error) {
            await speak("I can't hear you yet. Let's type it together.");
            if (startFlowCancelled) return;
            openManualPicker();
            return;
          }
          if (!(result2 instanceof Blob)) {
            await speak("I can't hear you yet. Let's type it together.");
            if (startFlowCancelled) return;
            openManualPicker();
            return;
          }
          const blob2 = result2;
          speak(ACK_LINE);
          try {
            const fd2 = new FormData();
            fd2.append("audio", blob2, "answer" + (tries + 1) + ".webm");
            fd2.append("child", childName());
            fd2.append("now", localTimeStr());
            if (planData.due) fd2.append("due", planData.due);
            if (planData.in_minutes) fd2.append("in_minutes", String(planData.in_minutes));
            fd2.append("tasks", JSON.stringify(planData.tasks || []));
            const r2 = await window.FocusNative.focusFetch(S.settings, "/api/focus/plan", { method: "POST", body: fd2 });
            if (r2.ok) {
              planData = await r2.json();
              // v1.4.2: speak the reply's say ONCE (no extra speak before recording)
              const loopDone = planData.tasks && planData.tasks.length && planData.need !== "due" && planData.need !== "tasks";
              if (planData.say && !loopDone) { await speak(planData.say); if (startFlowCancelled) return; }
            }
          } catch(e) { break; }
        }
      }
      // v1.4.2: Start session with tasks and due
      if (planData.tasks && planData.tasks.length) {
        startSession(planData.tasks, planData.due || null);
        if (planData.in_minutes > 0) { S.session.endAt = now() + planData.in_minutes * 60000; save(); pushState(); rerender(); }
        speak(START_LINE);
        speak(repeatLine());
        confirmSnaps();
        return;
      }
    }

    // 5. Offline or no tasks: speak fallback and open manual picker
    if (!planData || !planData.tasks || !planData.tasks.length) {
      await speak("I can't reach the computer, let's type it together.");
      if (startFlowCancelled) return;
      openManualPicker();
    }
  } catch(e) {
    removeSpeakOverlay();
    const recEl = document.getElementById("rec-overlay");
    if (recEl) recEl.remove();
    if (window.FocusNative) window.FocusNative.stopRecording();
    try {
      await speak("I can't reach the computer, let's type it together.");
      if (!startFlowCancelled) openManualPicker();
    } catch(e2) {
      openManualPicker();
    }
  } finally {
    removeSpeakOverlay();
    thinkingOff();
    const recEl = document.getElementById("rec-overlay");
    if (recEl) recEl.remove();
  }
}

// ---------------------------------------------------------------- v1.4.2: startSession with due
function startSession(tasks, due) {
  const sess = S.session;
  sess.active = true;
  sess.startedAt = now();
  sess.due = due || null;
  const snaps = [];
  sess.tasks = tasks.map(t => {
    const name = snapName(t.title || t.name || t.task || "Task", snaps);
    const id = t.id || uid();
    let deadline;
    if (due) {
      deadline = { type: "time", time: due };
    } else {
      deadline = t.deadline || { type: "duration", minutes: t.minutes || 30 };
    }
    return { id: id, name: name, deadline: deadline, done: false, startedAt: null };
  });
  sess.currentTaskId = sess.tasks.length ? sess.tasks[0].id : null;
  sess.taskStartedAt = sess.currentTaskId ? now() : null;
  if (sess.currentTaskId) {
    const first = sess.tasks.find(t => t.id === sess.currentTaskId);
    if (first) first.startedAt = now();
  }
  sess.outOfTime = false;
  sess.checkins = [];
  sess.checkinCount = 0;
  sess.ignoredCount = 0;
  sess.nextCheckinAt = null;
  sess.nudge = null;
  sess.lastInteractAt = 0;
  sess.allQueued = false;
  sess.snaps = snaps;
  learnNames(sess.tasks, snaps);
  sess.endAt = 0;
  sess.endAt = sessionEndMs();
  tickTaskId = sess.currentTaskId;
  S.log.unshift({ time: now(), type: "session_start", data: { tasks: sess.tasks.map(t => t.name), child: childName(), due: due || null } });
  save();
  pushState();
  startSyncIntervals(); // <--- added
  show("session");
  
}

// v1.4.19 (owner 12-02 18:35): saved task names - a name Alex used before is reused, so its lines are already made
const NAMES_KEY = "focusBuddy.names";
const NAME_FILLER = ["do", "my", "the", "a", "an", "to", "go", "finish", "some", "homework", "hw"];
function namesLoad() {
  try { const j = JSON.parse(localStorage.getItem(NAMES_KEY) || "null"); if (j && j.names && j.alias) return j; } catch (e) {}
  return { names: {}, alias: {} };
}
function namesSave(db) { try { localStorage.setItem(NAMES_KEY, JSON.stringify(db)); } catch (e) {} }
function nameKey(s) {
  const w = String(s || "").toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
  if (!w.length) return "";
  const kept = w.filter(x => NAME_FILLER.indexOf(x) < 0);
  return (kept.length ? kept : [w[w.length - 1]]).join(" ");
}
function nameDist(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) d[i] = [i];
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
function snapName(raw, snaps) {
  const name = String(raw || "").trim() || "Task";
  const db = namesLoad(), k = nameKey(name);
  if (!k) return name;
  if (db.names[k]) return db.names[k].name;
  if (db.alias[k] && db.names[db.alias[k]]) return db.names[db.alias[k]].name;
  let best = "", bestD = 99, tie = false;
  Object.keys(db.names).forEach(s => {
    const d = nameDist(k, s);
    if (d < bestD) { best = s; bestD = d; tie = false; }
    else if (d === bestD) tie = true;
  });
  if (!best || tie) return name;
  const short = Math.min(k.length, best.length);
  if (short >= 4 && k[0] === best[0] && bestD <= (short >= 8 ? 2 : 1)) {
    snaps.push({ key: k, said: name, to: best });
    return db.names[best].name;
  }
  return name;
}
function learnNames(tasks, snaps) {
  const db = namesLoad(), t = now();
  tasks.forEach(task => {
    const k = nameKey(task.name);
    if (!k) return;
    if (db.names[k]) db.names[k].used = t;
    else db.names[k] = { name: task.name, used: t };
  });
  snaps.forEach(x => { db.alias[x.key] = x.to; });
  namesSave(db);
}
async function confirmSnaps() {
  const s = S.session, snaps = (s.snaps || []).slice();
  if (!s.active || !snaps.length) return;
  const db = namesLoad();
  const saved = snaps.map(x => String((db.names[x.to] && db.names[x.to].name) || x.said).toLowerCase());
  await speak("I used your saved name" + (snaps.length > 1 ? "s" : "") + ": " + joinNames(saved) + ". Is that okay?");
  if (!S.session.active || S.session !== s) return;
  const txt = await listenAnswer(6);
  if (!txt || !(answerKind(txt) === "no" || / (wrong|different|change) /.test(" " + txt + " "))) return;
  const db2 = namesLoad(), t = now();
  snaps.forEach(x => {
    const canon = db2.names[x.to] ? db2.names[x.to].name : "";
    const task = s.tasks.find(tk => !tk.done && tk.name === canon);
    if (task) task.name = x.said;
    delete db2.alias[x.key];
    db2.names[x.key] = { name: x.said, used: t };
  });
  namesSave(db2);
  s.snaps = [];
  s.nudge = null;
  s.allQueued = false;
  save();
  pushState();
  show("session");
  speak("Okay, I'll call it " + joinNames(snaps.map(x => String(x.said).toLowerCase())) + ".");
}

function openManualPicker() {
  const defaults = window.FOCUS_DEFAULTS || {};
  const tasks = (defaults.defaultTasks || []).concat(libGet().tasks.filter(n => !(defaults.defaultTasks || []).some(t => String(t.name).toLowerCase() === n.toLowerCase())).map(n => ({ name: n })));
  openSheet(
    '<h2>Pick your tasks <button class="close" data-x>&times;</button></h2>' +
    '<p class="muted">Tap to select what you\'re working on:</p>' +
    tasks.map((t, i) => '<button class="pick" data-task="' + i + '"><b>' + esc(t.name) + '</b> <span class="muted">' + (t.deadline ? t.deadline.minutes + " min" : "") + '</span></button>').join("") +
    '<div style="height:12px"></div>' +
    '<button class="btn primary" id="start-selected">Start Focus Session</button>',
    (sh) => {
      sh.querySelector("[data-x]").onclick = closeSheet;
      let selected = [];
      sh.querySelectorAll("[data-task]").forEach(btn => {
        btn.onclick = () => {
          const idx = +btn.dataset.task;
          const t = tasks[idx];
          const existing = selected.findIndex(s => s.name === t.name);
          if (existing >= 0) {
            selected.splice(existing, 1);
            btn.style.background = "";
          } else {
            selected.push({ name: t.name, deadline: t.deadline });
            btn.style.background = "var(--brand-tint)";
          }
        };
      });
      sh.querySelector("#start-selected").onclick = () => {
        if (!selected.length) { toast("Pick at least one task!"); return; }
        closeSheet();
        startSession(selected, null);
      };
    }
  );
}

// v1.4.24 (owner 12-04 06:38): saved tasks and routines from her parents (GET /api/focus/library), kept for offline
const LIB_KEY = "focusBuddy.library";
function libGet() {
  try { const j = JSON.parse(localStorage.getItem(LIB_KEY) || "null"); if (j && Array.isArray(j.tasks) && Array.isArray(j.routines)) return j; } catch (e) {}
  return { tasks: [], routines: [] };
}
async function loadLibrary() {
  try {
    const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/library", { method: "GET" });
    if (!r.ok) return;
    const j = await r.json();
    if (!j || !Array.isArray(j.tasks) || !Array.isArray(j.routines)) return;
    const after = JSON.stringify({ tasks: j.tasks, routines: j.routines });
    if ((localStorage.getItem(LIB_KEY) || "") === after) return;
    localStorage.setItem(LIB_KEY, after);
    if (tab === "home" && !S.session.active && modal.classList.contains("hidden")) rerender();
  } catch (e) {}
}
function openRoutinePicker() {
  const routines = libGet().routines.filter(r => r.tasks && r.tasks.length);
  if (!routines.length) { toast("No routines yet - ask your mom or dad to add one!"); return; }
  openSheet(
    '<h2>Pick a routine <button class="close" data-x>&times;</button></h2>' +
    routines.map((r, i) => '<button class="pick" data-routine="' + i + '"><b>' + esc(r.name) + '</b> <span class="muted">' + esc(r.tasks.join(", ")) + '</span></button>').join(""),
    (sh) => {
      sh.querySelector("[data-x]").onclick = closeSheet;
      sh.querySelectorAll("[data-routine]").forEach(btn => {
        btn.onclick = () => { closeSheet(); startVoiceFlow(routines[+btn.dataset.routine]); };
      });
    }
  );
}

// ---------------------------------------------------------------- v1.4.3: Check-ins with 15s recording + error handling
async function triggerCheckin() {
  const sess = S.session;
  if (!sess.active) return;
  const cur = sess.tasks.find(t => t.id === sess.currentTaskId);
  if (!cur) return;

  const questions = (window.FOCUS_DEFAULTS || {}).checkinQuestions || ["how's it going?"];
  const q = questions[Math.floor(Math.random() * questions.length)].replace("{task}", cur.name);

  sess.checkinCount++;
  sess.lastCheckin = now();

  // 1. POST /api/focus/talk with heard='' (v1.4.2: new body format)
  let reply = null;
  try {
    const r = await withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/talk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildTalkBody(""))
    }), 15000);
    if (r.ok) {
      reply = await r.json();
      S.connStatus = "ok";
    }
  } catch(e) { /* offline */ }

  const sayText = (reply && reply.say) || ("Hey " + childName() + ", " + q);
  await speak(sayText);

  // 2. Record Alex's response (v1.4.3: 15 seconds)
  const result = await recordWithButton(15);
  if (!result) {
    // Cancelled -> ignoredCount++
    sess.ignoredCount++;
    save();
    return;
  }
  if (result && result.error) {
    // v1.4.3: recording error - skip voice answer, Done/Not yet/Help buttons still work
    return;
  }
  // v1.4.3: verify it's a Blob before use
  if (!(result instanceof Blob)) {
    sess.ignoredCount++;
    save();
    return;
  }
  const blob = result;

  // 3. POST /api/focus/checkin
  let transcription = "";
  try {
    const fd = new FormData();
    fd.append("audio", blob, "checkin.webm");
    fd.append("child", childName());
    fd.append("task", cur.name);
    const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/checkin", { method: "POST", body: fd });
    if (r.ok) {
      const data = await r.json();
      S.connStatus = "ok";
      transcription = data.transcription || "";
    }
  } catch(e) { /* offline - silent */ }

  // v1.4.2: empty transcription counts as no answer
  if (!transcription) {
    thinkingOff();
    sess.ignoredCount++;
    save();
    sess.checkins.push({ time: now(), task: cur.name });
    S.log.unshift({ time: now(), type: "checkin", data: { task: cur.name, child: childName(), heard: "" } });
    save();
    pushState();
    return;
  }

  // v1.4.2: got an answer -> reset ignoredCount
  sess.ignoredCount = 0;

  // 4. POST /api/focus/talk with heard=transcription (v1.4.2: new body format)
  let reply2 = null;
  try {
    const r2 = await withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/talk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildTalkBody(transcription))
    }), 15000);
    if (r2.ok) {
      reply2 = await r2.json();
      S.connStatus = "ok";
    }
  } catch(e) { /* silent */ }
  thinkingOff();

  // v1.4.2: handle reply
  if (reply2) {
    if (!reply2.all_done) handleTalkReply(reply2);
    if (reply2.say) await speak(reply2.say);
    if (reply2.all_done) handleTalkReply(reply2);
  }

  sess.checkins.push({ time: now(), task: cur.name });
  S.log.unshift({ time: now(), type: "checkin", data: { task: cur.name, child: childName(), heard: transcription } });
  save();
  pushState();
}

// ---------------------------------------------------------------- v1.4.2: Button handler with new /talk body
// v1.4.26 (owner 12-09 07:10): one Done/help tap at a time - repeat taps while Sunny answers are ignored, so lines never pile up
let checkinBusy = false;
async function handleCheckinButton(heard) {
  if (checkinBusy) return;
  checkinBusy = true;
  try { return await handleCheckinButton0(heard); } finally { checkinBusy = false; }
}
// v1.4.26 (owner 12-09 07:12): tapping a finished task asks before un-checking it
function undoOk(id) {
  const t = S.session.tasks.find(x => x.id === id);
  return !(t && t.done) || confirm("Undo this? " + t.name + " will be marked not done.");
}
async function handleCheckinButton0(heard) {
  const sess = S.session;
  if (!sess.active) return;
  const cur = sess.tasks.find(t => t.id === sess.currentTaskId);
  const taskName = cur ? cur.name : "";

  // v1.4.2: button press is an answer -> reset ignoredCount
  sess.ignoredCount = 0;

  // Try to send to PC (v1.4.2: new body format)
  let reply = null;
  try {
    const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/talk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildTalkBody(heard))
    });
    if (r.ok) {
      reply = await r.json();
      S.connStatus = "ok";
    }
  } catch(e) { /* offline */ }

  if (reply) {
    // v1.4.2: PC replied - use its instructions
    if (!reply.all_done) handleTalkReply(reply);
    if (reply.say) await speak(reply.say);

    // v1.4.2: Do NOT postAlert for distress/help when PC already handled it
    const isDistress = (heard === "I need help" || heard === "I'm stuck");
    if (isDistress && reply.intent !== "distress") {
      postAlert("needs_help", { task: taskName, child: childName() });
    }

    handleTalkReply(reply);
  } else {
    // v1.4.2: Offline - keep local button behavior
    const sayText = "";
    if (sayText) await speak(sayText);

    if (heard === "I'm done" || heard === "I'm doing great") {
      if (cur) {
        cur.done = true;
        const next = sess.tasks.find(t => !t.done);
        sess.currentTaskId = next ? next.id : null;
        sess.taskStartedAt = next ? now() : null;
        if (next) next.startedAt = now();
        if (!next) {
          finishSession();
        }
      }
    } else if (heard === "I need help" || heard === "I'm stuck") {
      sess.ignoredCount++;
      postAlert("needs_help", { task: taskName, child: childName() });
    } else if (heard === "I need a break") {
      postAlert("break_requested", { task: taskName, child: childName() });
    }

    save();
    pushState();
    if (tab === "session") rerender();
  }

  S.log.unshift({ time: now(), type: "button", data: { heard: heard, task: taskName, child: childName() } });
  save();
  pushState();
  if (tab === "session") rerender();
}

// ---------------------------------------------------------------- Poll commands
async function pollCommands() {
  try {
    loadLibrary();
    const since = S.lastCommandId || "0";
    const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/control?since=" + encodeURIComponent(since), { method: "GET" });
    if (r.ok) {
      const data = await r.json();
      S.connStatus = "ok";
      const cmds = data.commands || data.items || [];
      if (cmds.length) {
        // v1.4.27 (owner 12-09 19:32): a fresh tablet (no saved place in the list) does not replay old parent commands,
        // and a start or remind-now that is more than 10 minutes old is never acted on
        // v1.4.29 (e2e 12-14): the first poll after the app opens returns what was sent while it was closed - a fresh
        // tablet skips all of it, and a remind-now from then is never spoken late
        const fresh = !S.lastCommandId, backlog = !polledOnce;
        cmds.forEach(cmd => {
          const type = cmd.type || cmd.command || cmd.action || "";
          const sent = Date.parse(String(cmd.at || "").slice(0, 19));
          const age = sent ? now() - sent : Infinity;
          const skip = (backlog && (fresh || type === "remind_now")) || (age > 600000 && (type === "start_session" || type === "remind_now"));
          if (!skip) applyCommand(cmd);
          if (cmd.id) S.lastCommandId = String(cmd.id);
        });
        save();
        pushState();
        if (tab === "session") rerender();
      }
      polledOnce = true;
    }
  } catch(e) {
    // Silent - offline
  }
}
let polledOnce = false;

function applyCommand(cmd) {
  const type = cmd.type || cmd.command || cmd.action || "";
  const sess = S.session;
  if (type === "add_time") {
    const mins = cmd.minutes || cmd.amount || 5;
    if (sess.active) {
      sess.endAt = sessionEndMs() + mins * 60000;
      sess.outOfTime = false;
      sess.nudge = null;
      sess.allQueued = false;
      S.log.unshift({ time: now(), type: "cmd_add_time", data: { minutes: mins } });
    }
  } else if (type === "add_task") {
    const t = {
      id: uid(),
      name: cmd.name || cmd.task || "New task",
      deadline: cmd.deadline || { type: "duration", minutes: cmd.minutes || 20 },
      done: false,
      startedAt: null
    };
    sess.tasks.push(t);
    if (!sess.currentTaskId) { sess.currentTaskId = t.id; sess.taskStartedAt = now(); }
    S.log.unshift({ time: now(), type: "cmd_add_task", data: { task: t.name } });
  } else if (type === "remind_now") {
    const msg = cmd.message || cmd.words || "Time to focus, " + childName() + "!";
    speak(msg);
    S.log.unshift({ time: now(), type: "cmd_remind", data: { message: msg } });
  } else if (type === "remind_at") {
    const at = cmd.time || cmd.at;
    if (at) {
      sess.scheduledReminders.push({ at: at, message: cmd.message || cmd.words || "Reminder for " + childName(), id: uid() });
      S.log.unshift({ time: now(), type: "cmd_remind_at", data: { at: at } });
    }
  } else if (type === "start_session") {
    const names = (cmd.tasks || []).filter(Boolean);
    if (names.length) {
      S.log.unshift({ time: now(), type: "cmd_start", data: { tasks: names, due: cmd.due || null, routine: cmd.routine || null } });
      startSession(names.map(n => ({ title: n })), cmd.due || null);
      speak(START_LINE);
      speak(repeatLine());
    }
  } else if (type === "move_reminder") {
    // v1.4.26 (owner 12-09 07:13): the parent app moved a planned reminder to a new time
    const from = Number(cmd.from), to = Number(cmd.to), n = sess.nudge;
    if (sess.active && from && to > now()) {
      if (n && n.points.indexOf(from) >= 0) {
        n.points[n.points.indexOf(from)] = Math.min(to, n.end - 1000);
        n.points.sort((a, b) => a - b);
      } else {
        const r = (sess.scheduledReminders || []).find(x => reminderMs(x.at) === from);
        if (r) r.at = to;
      }
      S.log.unshift({ time: now(), type: "cmd_move_reminder", data: { from: from, to: to } });
    }
  } else if (type === "end_session") {
    sess.active = false;
    sess.currentTaskId = null;
    S.log.unshift({ time: now(), type: "cmd_end", data: { child: childName() } });
    if (tab === "session" || tab === "home") show("home");
  }
}

// ---------------------------------------------------------------- Intervals
let pushInterval = null;
let pollInterval = null;
let checkinInterval = null;
let timerInterval = null;

function startSyncIntervals() {
  stopSyncIntervals();
  pushInterval = setInterval(pushState, 30000);
  pollInterval = setInterval(pollCommands, 20000);
  if (S.session.active) {
    startCheckinInterval();
    startTimerTick();
  }
}

function stopSyncIntervals() {
  if (pushInterval) { clearInterval(pushInterval); pushInterval = null; }
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
  if (checkinInterval) { clearInterval(checkinInterval); checkinInterval = null; }
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
}

function scheduleNextCheckin() {
  S.session.nextCheckinAt = now() + calcCheckinInterval() * 1000;
  save();
}
function startCheckinInterval() {
  if (checkinInterval) { clearInterval(checkinInterval); checkinInterval = null; }
  if (S.session.active && !S.session.nextCheckinAt) scheduleNextCheckin();
}

let tickTaskId;
function timerTick() {
  if (speaking && speakStartedAt && now() - speakStartedAt > 60000) { speaking = false; speakStartedAt = 0; removeSpeakOverlay(); processSpeakQueue(); }
  const sess = S.session;
  // parent "remind at" reminders: speak each one whose time has come, then drop it
  if (sess.scheduledReminders && sess.scheduledReminders.length) {
    const due = sess.scheduledReminders.filter(r => reminderMs(r.at) && reminderMs(r.at) <= now());
    if (due.length) {
      sess.scheduledReminders = sess.scheduledReminders.filter(r => due.indexOf(r) < 0);
      save();
      due.forEach(r => speak(r.message || ("Reminder for " + childName())));
    }
  }
  if (!sess.active) return;
  // a new current task gets a fresh check-in gap
  if (tickTaskId === undefined) tickTaskId = sess.currentTaskId;
  else if (tickTaskId !== sess.currentTaskId) { tickTaskId = sess.currentTaskId; scheduleNextCheckin(); if (sess.currentTaskId && !(curTask() || {}).done) { speak(taskDoneLine()); const msLeft = sessionEndMs() - now(); if (msLeft > 0) speak(leftWords(msLeft) + " left. You've got this!"); } }
  nudgeTick();
  if (tab === "session") {
    const el = $(".ring-text .time");
    const shown = displayDeadline();
    if (el && shown) {
      const remaining = Math.max(0, shown - now());
      el.textContent = shown < now() ? "+" + fmtTime(now() - shown) : fmtTime(remaining);
      el.classList.toggle("urgent", remaining < 60000);
      const cur = sess.tasks.find(t => t.id === sess.currentTaskId);
      if (cur) {
        const total = cur.deadline && cur.deadline.type === "duration" ? cur.deadline.minutes * 60000 : 1800000;
        const pct = Math.max(0, Math.min(1, remaining / total));
        const circ = 2 * Math.PI * 100;
        const fg = $(".ring-fg");
        if (fg) fg.style.strokeDashoffset = circ * (1 - pct);
      }
    }
  }
}
function startTimerTick() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(timerTick, 1000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") { try { timerTick(); } catch (e) {} }
});

// ---------------------------------------------------------------- Render: Home
function renderHome() {
  const sess = S.session;
  let h = '<div class="home-layout">' + buddyHTML("idle") + '<div class="home-side">';
  h += '<div class="card" style="text-align:center">';
  if (sess.active) {
    h += '<h2 style="margin-bottom:8px">Session in progress</h2>';
    h += '<p class="muted">Started ' + fmtClock(new Date(sess.startedAt)) + '</p>';
    h += '<div style="height:12px"></div>';
    h += '<button class="btn sec" data-a="end-session">End Session</button>';
  } else {
    h += '<h2 style="margin-bottom:8px">Ready to focus, ' + esc(childName()) + '?</h2>';
    h += '<p class="muted" style="margin-bottom:16px">' + esc(buddyName()) + ' will help you stay on track!</p>';
    h += '<button class="btn primary big" data-a="start">Start Focus Session</button>';
    if (libGet().routines.some(r => r.tasks && r.tasks.length)) h += '<button class="btn sec" data-a="routine" style="margin-top:8px">Pick a routine</button>';
    h += '<button class="btn sec" data-a="manual" style="margin-top:8px">Type it instead</button>';
  }
  h += '</div>';
  if (S.connStatus === "off") {
    h += '<div class="card" style="background:#fff3cd;border:2px solid var(--warn)"><p style="font-size:.9rem;color:#856404">Offline mode - ' + esc(buddyName()) + ' will still help, but can\'t reach the computer.</p></div>';
  }
  h += '</div></div>';
  view.innerHTML = h;
}

// ---------------------------------------------------------------- Render: Session
function renderSession() {
  const sess = S.session;
  if (!sess.active) {
    view.innerHTML = '<div class="card break-card"><div class="emoji">&#127912;</div><h2>No active session</h2><p class="muted" style="margin-top:8px">Start a session from the Home tab.</p></div>';
    return;
  }

  const cur = sess.tasks.find(t => t.id === sess.currentTaskId);
  const dl = displayDeadline();
  const remaining = dl ? Math.max(0, dl - now()) : 0;

  const total = Math.max(60000, (dl || now()) - (sess.startedAt || now()));
  const pct = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 0;
  const radius = 100;
  const circ = 2 * Math.PI * radius;
  const offset = circ * (1 - pct);

  let h = '<div class="session-layout"><div class="session-hero">' + buddyHTML("idle") + '<div class="timer-ring">';
  h += '<svg width="220" height="220" viewBox="0 0 220 220"><circle class="ring-bg" cx="110" cy="110" r="' + radius + '"/><circle class="ring-fg" cx="110" cy="110" r="' + radius + '" stroke-dasharray="' + circ + '" stroke-dashoffset="' + offset + '"/></svg>';
  h += '<div class="ring-text"><span class="time' + (remaining < 60000 ? ' urgent' : '') + '">' + (dl && dl < now() ? "+" + fmtTime(now() - dl) : fmtTime(remaining)) + '</span><span class="label">' + (cur ? esc(cur.name) : "Time") + '</span></div>';
  h += '</div></div>';

  if (sess.outOfTime) {
    h += '<div class="overtime-card"><h3>Out of time!</h3><p>That\'s okay, ' + esc(childName()) + '! Take a breather.</p></div>';
  }

  h += '<div class="card tasks-card"><h3 style="margin-bottom:12px">Tasks</h3>';
  sess.tasks.forEach(t => {
    const isActive = t.id === sess.currentTaskId;
    const cls = t.done ? "done" : isActive ? "active" : "";
    h += '<div class="task-item ' + cls + '" data-id="' + esc(t.id) + '" data-a="toggle-task">';
    h += '<div class="tcheck" data-a="toggle-task" data-id="' + esc(t.id) + '">' + (t.done ? "&#10003;" : "") + '</div>';
    h += '<span class="tname">' + esc(t.name) + '</span>';
    if (!t.done) h += '<span class="tgrip" aria-label="Drag to reorder">&#8942;&#8942;</span>';
    h += '</div>';
  });
  h += '</div>';

  const buttons = (window.FOCUS_DEFAULTS || {}).offlineButtons || [];
  h += '<div class="card checkin-card"><h3 style="margin-bottom:12px">How\'s it going?</h3><div class="checkin-btns">';
  buttons.slice(0, 6).forEach(b => {
    h += '<button class="btn sec" data-a="checkin-btn" data-heard="' + esc(b.heard) + '">' + (b.emoji ? '<span class="task-emoji">' + b.emoji + '</span>' : '') + esc(b.label) + '</button>';
  });
  h += '</div></div>';

  h += '<button class="btn danger" data-a="end-session">End Session</button>';

  h += '</div>';
  view.innerHTML = h;
}

// v1.4.20 (owner 12-03 12:30): drag the grip on a task to change the order; the first unfinished task is the current one
let taskDrag = null;
function taskDragStart(e) {
  const grip = e.target.closest ? e.target.closest(".tgrip") : null;
  if (!grip) return;
  const item = grip.closest(".task-item"), list = item ? item.parentNode : null;
  if (!item || !list) return;
  e.preventDefault();
  try { grip.setPointerCapture(e.pointerId); } catch (err) {}
  item.classList.add("dragging");
  taskDrag = { item: item, list: list, id: e.pointerId };
}
function taskDragMove(e) {
  if (!taskDrag || e.pointerId !== taskDrag.id) return;
  e.preventDefault();
  const items = Array.from(taskDrag.list.querySelectorAll(".task-item")).filter(x => x !== taskDrag.item);
  let before = null;
  for (const x of items) {
    const r = x.getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) { before = x; break; }
  }
  if (before) { if (taskDrag.item.nextSibling !== before) taskDrag.list.insertBefore(taskDrag.item, before); }
  else if (taskDrag.list.lastElementChild !== taskDrag.item) taskDrag.list.appendChild(taskDrag.item);
}
function taskDragEnd(e) {
  if (!taskDrag || e.pointerId !== taskDrag.id) return;
  const ids = Array.from(taskDrag.list.querySelectorAll(".task-item")).map(x => x.dataset.id);
  taskDrag.item.classList.remove("dragging");
  taskDrag = null;
  reorderTasks(ids);
}
function reorderTasks(ids) {
  const s = S.session;
  if (!s.active) return;
  const byId = {};
  s.tasks.forEach(t => { byId[t.id] = t; });
  const order = ids.map(id => byId[id]).filter(Boolean);
  s.tasks.forEach(t => { if (order.indexOf(t) < 0) order.push(t); });
  const before = s.tasks.map(t => t.id).join(",");
  s.tasks = order;
  if (order.map(t => t.id).join(",") === before) { rerender(); return; }
  const next = s.tasks.find(t => !t.done);
  if (next && next.id !== s.currentTaskId) {
    s.currentTaskId = next.id;
    s.taskStartedAt = now();
    next.startedAt = now();
    tickTaskId = next.id;
  }
  s.nudge = null;
  s.allQueued = false;
  save();
  pushState();
  rerender();
}
view.addEventListener("pointerdown", taskDragStart);
view.addEventListener("pointermove", taskDragMove);
view.addEventListener("pointerup", taskDragEnd);
view.addEventListener("pointercancel", taskDragEnd);

// ---------------------------------------------------------------- Render: Log
function renderLog() {
  if (!S.log.length) {
    view.innerHTML = '<div class="card"><p class="muted">No activity yet. Start a session to see logs here.</p></div>';
    return;
  }
  let h = '';
  S.log.slice(0, 50).forEach(entry => {
    const d = new Date(entry.time);
    h += '<div class="log-entry"><div class="lt">' + fmtDate(d) + ' ' + fmtClock(d) + '</div><div class="ld">' + esc(entry.type) + '</div>';
    if (entry.data) {
      const keys = Object.keys(entry.data).slice(0, 3);
      keys.forEach(k => {
        let v = entry.data[k];
        if (typeof v === "object") v = JSON.stringify(v);
        h += '<div class="muted">' + esc(k) + ': ' + esc(String(v).slice(0, 80)) + '</div>';
      });
    }
    h += '</div>';
  });
  view.innerHTML = h;
}

// ---------------------------------------------------------------- Render: Settings
function renderSettings() {
  let h = '<div class="set-group"><h3>Connection</h3>';
  h += '<label class="muted">Server address</label><input id="set-server" value="' + esc(S.settings.server) + '" placeholder="http://localhost:8080">';
  h += '<label class="muted">Password</label><input id="set-pass" type="password" value="' + esc(S.settings.password) + '" placeholder="Sync password">';
  h += '<button class="btn sec small" data-a="save-conn">Save Connection</button></div>';

  h += '<div class="set-group"><h3>Names</h3>';
  h += '<label class="muted">Child name</label><input id="set-child" value="' + esc(S.settings.childName) + '">';
  h += '<label class="muted">Buddy\'s name</label><input id="set-buddy" value="' + esc(S.settings.buddyName) + '">';
  h += '<button class="btn sec small" data-a="save-names">Save Names</button></div>';

  h += '<div class="set-group"><h3>Data</h3>';
  h += '<button class="btn sec small" data-a="export">Export Data</button>';
  h += '<button class="btn danger small" data-a="reset">Reset All Data</button></div>';

  h += '<div class="set-group"><h3>About</h3>';
  h += '<p class="muted">Focus Buddy v1.4.29</p>';
  h += '<p class="muted">Connection: ' + esc(S.connStatus) + '</p>';
  if (S.pendingSync.length) h += '<p class="muted">' + S.pendingSync.length + ' pending sync item(s)</p>';
  h += '</div>';

  view.innerHTML = h;
}

// ---------------------------------------------------------------- Event delegation (set up ONCE)
view.addEventListener("click", e => {
  const b = e.target.closest("[data-a]");
  if (!b) return;
  const a = b.dataset.a;

  if (a === "start") {
    startVoiceFlow();
  } else if (a === "routine") {
    openRoutinePicker();
  } else if (a === "manual") {
    openManualPicker();
  } else if (a === "end-session") {
    if (confirm("End the focus session?")) {
      S.session.active = false;
      S.session.currentTaskId = null;
      S.log.unshift({ time: now(), type: "session_end", data: { child: childName(), reason: "manual" } });
      save();
      pushState();
      stopSyncIntervals();
      startSyncIntervals();
      show("home");
    }
  } else if (a === "toggle-task" && !e.target.closest(".tgrip") && undoOk(b.dataset.id)) {
    const t = S.session.tasks.find(x => x.id === b.dataset.id);
    if (t) {
      t.done = !t.done;
      if (t.done && S.session.currentTaskId === t.id) {
        const next = S.session.tasks.find(x => !x.done);
        S.session.currentTaskId = next ? next.id : null;
        S.session.taskStartedAt = next ? now() : null;
        if (next) next.startedAt = now();
        if (!next) {
          finishSession();
        }
      }
      save();
      pushState();
      rerender();
    }
  } else if (a === "checkin-btn") {
    handleCheckinButton(b.dataset.heard);
  } else if (a === "save-conn") {
    S.settings.server = ($("#set-server").value || "").trim();
    S.settings.password = $("#set-pass").value || "";
    save();
    toast("Connection saved.");
  } else if (a === "save-names") {
    S.settings.childName = ($("#set-child").value || "").trim() || "Alex";
    S.settings.buddyName = ($("#set-buddy").value || "").trim() || "Sunny";
    save();
    toast("Names saved.");
  } else if (a === "export") {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a2 = document.createElement("a");
    a2.href = url;
    a2.download = "focus-buddy-backup.json";
    a2.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Exported.");
  } else if (a === "reset") {
    if (confirm("Erase ALL Focus Buddy data and start over?")) {
      S = fresh();
      save();
      stopSyncIntervals();
      startSyncIntervals();
      show("home");
      toast("Reset complete.");
    }
  }
});

// ---------------------------------------------------------------- Init
// v1.4.3: Request microphone permission at startup (tablet only)
requestMicPermission();
// v1.4.3: Warm up TTS on app start
warmUpTTS();
startSyncIntervals();
loadLibrary();
show("home");
syncOnOpen();

// v1.4.29 (e2e 12-14): a tablet opened while a session runs on another device (new tablet, app reinstalled) picks that
// session up from the PC instead of reporting "no session" over it; then it reads what the parent sent while it was closed
async function syncOnOpen() {
  try { await adoptServerSession(); } catch (e) {}
  pollCommands();
}
async function adoptServerSession() {
  if (S.session.active) return false;
  const r = await window.FocusNative.focusFetch(S.settings, "/api/focus/state", { method: "GET" });
  if (!r.ok) return false;
  const st = await r.json();
  const end = Date.parse(st.due || "");
  const tasks = (st.tasks || []).filter(t => t && t.name);
  if (!st.active || !tasks.some(t => !t.done) || !(end > now() + 60000) || S.session.active) return false;
  const c = await window.FocusNative.focusFetch(S.settings, "/api/focus/control?since=" + encodeURIComponent(S.lastCommandId || "0"), { method: "GET" });
  if (c.ok) { const d = await c.json(); (d.commands || []).forEach(x => { if (x.id) S.lastCommandId = String(x.id); }); }
  if (S.session.active) return false;
  const e = new Date(end), at = String(e.getHours()).padStart(2, "0") + ":" + String(e.getMinutes()).padStart(2, "0");
  const sess = S.session, n = now();
  sess.active = true;
  sess.startedAt = Number(st.startedAt) || n;
  sess.due = null;
  sess.tasks = tasks.map(t => ({ id: t.id || uid(), name: t.name, deadline: { type: "time", time: at }, done: !!t.done, startedAt: null }));
  const cur = sess.tasks.find(t => !t.done && t.name === st.currentTask) || sess.tasks.find(t => !t.done);
  sess.currentTaskId = cur.id;
  sess.taskStartedAt = n;
  cur.startedAt = n;
  sess.outOfTime = false;
  sess.checkins = [];
  sess.checkinCount = 0;
  sess.ignoredCount = 0;
  sess.nextCheckinAt = null;
  sess.nudge = null;
  sess.lastInteractAt = 0;
  sess.allQueued = false;
  sess.snaps = [];
  sess.scheduledReminders = [];
  sess.endAt = end;
  tickTaskId = sess.currentTaskId;
  S.log.unshift({ time: n, type: "session_adopt", data: { tasks: sess.tasks.map(t => t.name), child: childName() } });
  save();
  startSyncIntervals();
  show("session");
  pushState();
  return true;
}

function finishSession() {
  S.session.active = false;
  S.session.currentTaskId = null;
  S.log.unshift({ time: now(), type: "session_end", data: { child: childName(), reason: "all_done" } });
  celebrate();
  playChime();
  speak("You did it, " + childName() + "! Everything is done. Great job!");
  stopSyncIntervals();
  startSyncIntervals();
  save();
  pushState();
  if (tab === "session") rerender();
}
// v1.4.23 (owner 12-03 19:49/19:50): event log of every interaction (text only) -> PC /api/focus/events; kept on the tablet until the PC has it
const EV_KEY = "focusBuddy.events";
let evQ = [];
try { evQ = JSON.parse(localStorage.getItem(EV_KEY) || "[]") || []; } catch (e) { evQ = []; }
let evBusy = false;
function evSave() { try { localStorage.setItem(EV_KEY, JSON.stringify(evQ)); } catch (e) {} }
function ev(type, data) {
  try {
    const s = S.session || {};
    const cur = s.active ? (s.tasks || []).find(t => t.id === s.currentTaskId) : null;
    evQ.push(Object.assign({ at: localTimeStr(), type: type, session: !!s.active, task: cur ? cur.name : "", screen: tab }, data || {}));
    if (evQ.length > 3000) evQ = evQ.slice(-3000);
    evSave();
  } catch (e) {}
}
async function evFlush() {
  if (evBusy || !evQ.length || !window.FocusNative) return;
  evBusy = true;
  const batch = evQ.slice(0, 200);
  try {
    const r = await withFetchTimeout(window.FocusNative.focusFetch(S.settings, "/api/focus/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ child: childName(), events: batch }) }), 15000);
    if (r.ok) { evQ = evQ.slice(batch.length); evSave(); }
  } catch (e) {}
  evBusy = false;
}
setInterval(evFlush, 5000);
document.addEventListener("click", e => {
  const b = e.target.closest("button, [data-a]");
  if (!b) return;
  const tid = b.dataset.id || "";
  const item = tid ? ((S.session.tasks || []).find(t => t.id === tid) || {}).name || "" : "";
  ev("tap", { button: String(b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60), action: b.dataset.a || b.dataset.tab || b.id || "", heard: b.dataset.heard || "", item: item });
}, true);
document.addEventListener("visibilitychange", () => ev("app_" + document.visibilityState));
window.addEventListener("error", e => ev("app_error", { error: String(e.message || "").slice(0, 200), line: e.lineno || 0 }));
const evConfirm0 = window.confirm.bind(window);
window.confirm = function(msg) { const ok = evConfirm0(msg); ev("confirm", { question: String(msg), answer: ok ? "OK" : "Cancel" }); return ok; };
const evSpeak0 = speak;
speak = function(text) { ev("sunny_says", { text: String(text || "") }); return evSpeak0(text); };
const evRecord0 = recordWithButton;
recordWithButton = function(maxSec) {
  ev("mic_open", { seconds: maxSec });
  return Promise.resolve(evRecord0(maxSec)).then(r => {
    ev("mic_closed", { result: r === null ? "cancelled" : (r && r.error) ? "error: " + r.error : (r instanceof Blob ? "audio " + r.size + " bytes" : "nothing") });
    return r;
  });
};
const evListen0 = listenAnswer;
listenAnswer = async function(sec) {
  const r = await evListen0(sec);
  ev("kid_said", { text: r === null ? "(cancelled)" : String(r || ""), to: "reminder question" });
  return r;
};
const evAlert0 = postAlert;
postAlert = function(type, data) { ev("parent_alert", { alert: type }); return evAlert0(type, data); };
const evStart0 = startSession;
startSession = function(tasks, due) {
  const r = evStart0(tasks, due);
  ev("session_start", { tasks: S.session.tasks.map(t => t.name), due: due || "" });
  return r;
};
const evFinish0 = finishSession;
finishSession = function() { ev("session_all_done"); return evFinish0(); };
const evDone0 = markCurrentDone;
markCurrentDone = function() { ev("task_done"); return evDone0(); };
const evReorder0 = reorderTasks;
reorderTasks = function(ids) { const r = evReorder0(ids); ev("reorder", { order: S.session.tasks.map(t => t.name) }); return r; };
ev("app_open", { version: (document.querySelector('meta[name="version"]') || {}).content || "" });
})(); 
