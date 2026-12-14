/* Focus Buddy Parent v1.3.2 (2025) - parent-side companion for the Focus Buddy tablet app.
   Live view, notifications, per-phone mute, controls. All data in localStorage ("focusBuddyParent.v1").
   Runs in any browser and inside the Android WebView wrapper (Capacitor).
   v1.2.0: proper LocalNotifications (channel, int ids, permissions), foreground service with retry,
           alerts poll with since param + first-poll skip, 20s poll interval, local timer countdown,
           control response message in toast, test notification button.
   v1.2.1: BUG FIX - first poll with no alerts sets lastAlertId=0 so next alert notifies;
           AWAY-FROM-HOME - FOCUS_SYNC connection (cloudflare -> settings -> baked tailscale/lan). */
(function () {
  "use strict";
  var KEY = "focusBuddyParent.v1";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.from((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); };

  // ---------------------------------------------------------------- state
  function fresh() {
    return {
      v: 1,
      phoneName: "",
      cfg: { cloudflare: { url: "", appKey: "", clientId: "", clientSecret: "" }, lan: "", tailscale: "", password: "" },
      muteUntil: 0,
      lastAlertId: undefined,
      lastState: null,
      lastPoll: 0,
      connOk: false,
      notifGranted: true
    };
  }
  var S = load();
  function load() {
    try {
      var j = JSON.parse(localStorage.getItem(KEY) || "null");
      if (j && j.v === 1) return Object.assign(fresh(), j);
    } catch (e) { /* */ }
    return fresh();
  }
  function save() {
    localStorage.setItem(KEY, JSON.stringify(S));
  }

  // ---------------------------------------------------------------- UI plumbing
  var tab = "live";
  var view = $("#view"), modal = $("#modal"), sheet = $("#sheet");
  var toastTimer = null;
  function toast(t) {
    var el = $("#toast");
    el.textContent = t;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add("hidden"); }, 2800);
  }
  function openSheet(html, onOpen) {
    sheet.innerHTML = html;
    modal.classList.remove("hidden");
    if (onOpen) onOpen(sheet);
  }
  function closeSheet() {
    modal.classList.add("hidden");
    sheet.innerHTML = "";
  }
  modal.addEventListener("click", function (e) { if (e.target === modal) closeSheet(); });

  window.jkwBack = function () {
    if (!modal.classList.contains("hidden")) { closeSheet(); return true; }
    if (tab !== "live") { show("live"); return true; }
    return false;
  };

  $$("#tabs button").forEach(function (b) { b.addEventListener("click", function () { show(b.dataset.tab); }); });

  function show(t) {
    tab = t;
    $$("#tabs button").forEach(function (b) { b.classList.toggle("on", b.dataset.tab === t); });
    $("#title").textContent = { live: "Live View", controls: "Controls", settings: "Settings" }[t];
    if (S.phoneName) $("#topinfo").textContent = S.phoneName + "'s phone";
    else $("#topinfo").textContent = "";
    ({ live: renderLive, controls: renderControls, settings: renderSettings })[t]();
  }
  var rerender = function () { show(tab); };

  // ---------------------------------------------------------------- setup (first open)
  function needsSetup() { return !S.phoneName; }
  function renderSetup() {
    view.innerHTML = '<div class="card setup-card">' +
      '<h2>&#128064; Welcome!</h2>' +
      '<p>What should this phone be called?<br>(e.g. Dad, Mom, or your name)</p>' +
      '<div class="presets">' +
      '<button data-preset="Dad">Dad</button>' +
      '<button data-preset="Mom">Mom</button>' +
      '</div>' +
      '<input id="setupname" placeholder="Type a name..." autocomplete="off">' +
      '<button class="btn grow" data-a="setupgo">Let\'s Go &#10142;</button>' +
      '</div>';
    var inp = $("#setupname");
    $$(".presets button").forEach(function (b) { b.onclick = function () {
      inp.value = b.dataset.preset;
      $$(".presets button").forEach(function (x) { x.classList.toggle("sel", x === b); });
    }; });
    setTimeout(function () { inp.focus(); }, 100);
  }

  // ---------------------------------------------------------------- API helpers
  async function apiGet(path) {
    var r = await window.FbpNative.apiFetch(S.cfg, path, { method: "GET" });
    if (r.status === 401) throw new Error("Wrong password. Check Settings.");
    if (!r.ok) {
      var j = null; try { j = await r.json(); } catch (e) { /* */ }
      throw new Error((j && (j.error || j.detail)) || ("API error " + r.status));
    }
    return r.json();
  }
  async function apiPost(path, body) {
    var r = await window.FbpNative.apiFetch(S.cfg, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    });
    if (r.status === 401) throw new Error("Wrong password. Check Settings.");
    if (!r.ok) {
      var j = null; try { j = await r.json(); } catch (e) { /* */ }
      throw new Error((j && (j.error || j.detail)) || ("API error " + r.status));
    }
    return r.json();
  }

  // ---------------------------------------------------------------- polling
  var pollTimer = null;
  var timerInterval = null;

  function startPolling() {
    if (pollTimer) return;
    window.FbpNative.startForeground();
    poll();
    pollTimer = setInterval(poll, (window.FBP || { POLL_MS: 20000 }).POLL_MS);
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    window.FbpNative.stopForeground();
  }

  // Local timer countdown (every second)
  function startTimerCountdown() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(updateTimerDisplay, 1000);
    updateTimerDisplay();
  }
  function stopTimerCountdown() {
    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  }
  function updateTimerDisplay() {
    var el = $("#timerval");
    if (!el || !S.lastState || S.lastState.timeRemaining == null) return;
    var elapsed = Math.floor((Date.now() - S.lastPoll) / 1000);
    var remaining = Math.max(0, S.lastState.timeRemaining - elapsed);
    var mins = Math.floor(remaining / 60);
    var secs = remaining % 60;
    el.textContent = mins + ":" + String(secs).padStart(2, "0");
    el.classList.toggle("low", remaining < 300);
  }

  async function poll() {
    if (needsSetup()) return;
    // State poll
    try {
      var state = await apiGet("/api/focus/state");
      S.lastState = state;
      S.lastPoll = Date.now();
      S.connOk = true;
      save();
      if (tab === "live") { rerender(); startTimerCountdown(); }
    } catch (e) {
      S.connOk = false;
      save();
      if (tab === "live") rerender();
    }
    // Alerts poll
    try {
      await pollAlerts();
    } catch (e) { /* alerts poll failed, non-critical */ }
  }

  function isMuted() { return Date.now() < S.muteUntil; }

  async function pollAlerts() {
    var since = S.lastAlertId != null ? S.lastAlertId : 0;
    var data = await apiGet("/api/focus/alerts?since=" + since);
    var alerts = (data && data.alerts) || [];

    // v1.2.1 BUG FIX: if first poll (lastAlertId == null) returns no alerts,
    // set lastAlertId = 0 so the NEXT real alert is not swallowed.
    if (!alerts.length) {
      if (S.lastAlertId == null) {
        S.lastAlertId = 0;
        save();
      }
      return;
    }

    var maxId = 0;
    alerts.forEach(function (a) { if (a.id > maxId) maxId = a.id; });

    if (S.lastAlertId == null) {
      // First poll after install: only record the highest id, do NOT notify old alerts
      S.lastAlertId = maxId;
      save();
      return;
    }

    // Normal poll: notify new alerts
    alerts.forEach(function (a) {
      // Muted phone skips everything except distress
      if (isMuted() && a.type !== "distress") return;
      var meta = (window.FBP || {}).ALERT_TYPES && (window.FBP.ALERT_TYPES[a.type]) || { label: a.type, icon: "\uD83D\uDD14" };
      var title = meta.icon + " " + (a.label || meta.label);
      window.FbpNative.notify(title, a.message || a.type);
    });
    S.lastAlertId = maxId;
    save();
  }

  // ---------------------------------------------------------------- Live tab
  function renderLive() {
    if (needsSetup()) { renderSetup(); return; }
    var st = S.lastState;
    var h = "";

    // Connection status
    h += '<div class="conn-status"><span class="conn-dot ' + (S.connOk ? "ok" : "err") + '"></span>' +
      '<span>' + (S.connOk ? "Connected" : "Disconnected") + (S.lastPoll ? " \u00B7 " + new Date(S.lastPoll).toLocaleTimeString() : "") + '</span></div>';

    // Notification permission card
    if (!S.notifGranted) {
      h += '<div class="notif-off" data-a="allownotif"><div class="label">&#128276; Notifications are off - tap to allow</div></div>';
    }

    // Mute banner
    if (isMuted()) {
      var until = new Date(S.muteUntil);
      h += '<div class="mute-banner"><div><div class="label">&#128263; Muted</div><div class="time">until ' + until.toLocaleTimeString() + ' ' + until.toLocaleDateString() + '</div></div>' +
        '<button class="btn small warn" data-a="unmute">Unmute</button></div>';
    }

    if (!st) {
      h += '<div class="card" style="text-align:center;padding:30px">' +
        '<p style="font-size:2rem;margin-bottom:10px">&#128266;</p>' +
        '<p class="muted">Waiting for Alex\'s session data...</p>' +
        '<p class="muted" style="margin-top:6px">Make sure the tablet is on and connected.</p>' +
        '</div>';
      view.innerHTML = h;
      return;
    }

    // Timer (with local countdown)
    var timeLeft = st.timeRemaining != null ? st.timeRemaining : null;
    if (timeLeft != null) {
      var elapsed = Math.floor((Date.now() - S.lastPoll) / 1000);
      var remaining = Math.max(0, timeLeft - elapsed);
      var mins = Math.floor(remaining / 60);
      var secs = remaining % 60;
      var low = remaining < 300;
      h += '<div class="card"><div class="timer' + (low ? " low" : "") + '" id="timerval">' + mins + ":" + String(secs).padStart(2, "0") + '</div>' +
        '<p class="muted" style="text-align:center">time remaining</p></div>';
    }

    // Current task
    if (st.currentTask) {
      h += '<div class="card"><h3>&#128204; Current Task</h3><p style="font-size:1.05rem;font-weight:600">' + esc(st.currentTask) + '</p></div>';
    }

    // Tasks list
    var tasks = st.tasks || [];
    if (tasks.length) {
      h += '<div class="card"><h3>&#128221; Tasks <span class="muted">' + tasks.filter(function (t) { return t.done; }).length + "/" + tasks.length + ' done</span></h3>';
      tasks.forEach(function (t) {
        var cls = t.done ? "done" : (t.name === st.currentTask ? "current" : "");
        h += '<div class="task ' + cls + '"><span class="dot">' + (t.done ? "&#10003;" : "") + '</span><span class="name">' + esc(t.name) + '</span></div>';
      });
      h += '</div>';
    }

    // v1.3.1 (owner 12-09 07:13): Bestie's planned reminders - see when they happen and change their times
    if (st.active) {
      var rems = (st.reminders || []).filter(function (r) { return r.at > Date.now(); });
      h += '<div class="card"><h3>&#9200; Reminders <span class="muted">' + rems.length + ' planned</span></h3>';
      rems.forEach(function (r) { h += '<div class="task"><span class="name">' + remTime(r.at) + ' &middot; ' + esc(remLabel(r)) + '</span></div>'; });
      if (!rems.length) h += '<p class="muted">No reminders planned right now.</p>';
      h += '<button class="btn sec small" data-a="remtimeline" style="margin-top:8px">Change times</button></div>';
    }

    // Last said
    if (st.lastSaid) {
      h += '<div class="lastsaid">&#128229; "' + esc(st.lastSaid) + '"</div>';
    }

    view.innerHTML = h;
  }

  // ---------------------------------------------------------------- Controls tab
  function renderControls() {
    if (needsSetup()) { renderSetup(); return; }
    loadLib();
    var h = startHTML() + '<div class="section-label">Add Time</div>' +
      '<div class="row" style="margin-bottom:16px">' +
      '<button class="btn grow" data-a="addtime" data-min="5">+5 min</button>' +
      '<button class="btn grow" data-a="addtime" data-min="10">+10 min</button>' +
      '<button class="btn grow" data-a="addtime" data-min="15">+15 min</button>' +
      '</div>' +
      '<div class="row" style="margin-bottom:20px">' +
      '<input id="custommin" type="number" min="1" max="120" placeholder="Custom minutes" style="flex:1">' +
      '<button class="btn sec" data-a="addtimecustom">Add</button>' +
      '</div>';

    h += '<div class="section-label">Add Task</div>' +
      '<div class="row" style="margin-bottom:20px">' +
      '<input id="newtask" placeholder="What should she do?" style="flex:1" autocomplete="off">' +
      '<button class="btn small" data-a="addtask" aria-label="Voice">&#127908;</button>' +
      '<button class="btn" data-a="addtaskgo">Add</button>' +
      '</div>';

    h += '<div class="section-label">Remind Her</div>' +
      '<div class="row" style="margin-bottom:10px">' +
      '<button class="btn grow" data-a="remindnow">Remind Now</button>' +
      '</div>' +
      '<div class="row" style="margin-bottom:10px">' +
      '<input id="remindwords" placeholder="Custom words (optional)" style="flex:1" autocomplete="off">' +
      '</div>' +
      '<div class="row" style="margin-bottom:20px">' +
      '<input id="remindtime" type="time" style="flex:1">' +
      '<button class="btn sec" data-a="remindat">Remind At</button>' +
      '</div>';

    h += '<div class="section-label">Session</div>' +
      '<button class="btn danger grow" data-a="endsession" style="margin-bottom:12px">&#9632; End Session</button>' +
      '<p class="muted">Ending the session stops the timer and marks the session complete on the tablet.</p>';

    view.innerHTML = h;
  }

  // v1.3.0 (owner 12-04 07:09): parent app version + the tablet app version Alex is running (sent by the tablet as debug.v)
  function versionsHTML() {
    var dbg = (S.lastState && S.lastState.debug) || {};
    var mine = (document.querySelector('meta[name="version"]') || {}).content || "?";
    var seen = dbg.at ? new Date(dbg.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
    return '<h3>&#8505;&#65039; Versions</h3>' +
      '<p style="margin-bottom:6px">Parent app (this phone): <b>v' + esc(mine) + '</b></p>' +
      '<p>Alex&#39;s tablet app: ' + (dbg.v ? '<b>v' + esc(dbg.v) + '</b>' + (seen ? ' <span class="muted">(last seen ' + esc(seen) + ')</span>' : '') : '<span class="muted">not seen yet</span>') + '</p>';
  }

  // ---------------------------------------------------------------- Settings tab
  function renderSettings() {
    if (needsSetup()) { renderSetup(); return; }
    var c = S.cfg;
    var h = '<div class="card">' +
      '<h3>&#128241; This Phone</h3>' +
      '<div class="field"><label>Phone Name</label><input id="setphonename" value="' + esc(S.phoneName) + '" placeholder="Dad, Mom..."></div>' +
      '</div>';

    h += '<div class="card">' +
      '<h3>&#128263; Notifications</h3>';
    if (isMuted()) {
      var until = new Date(S.muteUntil);
      h += '<div class="mute-banner" style="margin-bottom:10px"><div><div class="label">Muted until ' + until.toLocaleTimeString() + ' ' + until.toLocaleDateString() + '</div></div>' +
        '<button class="btn small warn" data-a="unmute">Unmute</button></div>';
    } else {
      h += '<p class="muted" style="margin-bottom:10px">Notifications are on. Distress alerts always come through.</p>';
    }
    h += '<div class="row" style="margin-bottom:8px">';
    (window.FBP || {}).MUTE_OPTIONS.forEach(function (m, i) {
      h += '<button class="btn sec small grow" data-a="mute" data-i="' + i + '">' + m.label + '</button>';
    });
    h += '</div><button class="btn sec small grow" data-a="mutecustom" style="margin-top:4px">Custom duration...</button>';
    h += '<div style="height:12px"></div>';
    h += '<button class="btn success grow" data-a="testnotif">&#128276; Test Notification</button>';
    h += '</div>';

    h += '<div class="card">' +
      '<h3>&#127760; Server</h3>' +
      '<div class="field"><label>Cloudflare URL</label><input id="setcfurl" value="' + esc(c.cloudflare.url) + '" placeholder="https://your-subdomain.workers.dev"></div>' +
      '<div class="field"><label>App Key</label><input id="setcfkey" value="' + esc(c.cloudflare.appKey) + '" placeholder="X-JKW-App-Key value"></div>' +
      '<div class="field"><label>LAN URL</label><input id="setlan" value="' + esc(c.lan) + '" placeholder="http://localhost:8080"></div>' +
      '<div class="field"><label>Tailscale URL</label><input id="settail" value="' + esc(c.tailscale) + '" placeholder="http://your-server.tailnet.ts.net:8080"></div>' +
      '<div class="field"><label>Password (Basic auth)</label><input id="setpass" type="password" value="' + esc(c.password) + '" placeholder="focus:password"></div>' +
      '<button class="btn grow" data-a="saveserver">Save Server Settings</button>' +
      '<div style="height:8px"></div>' +
      '<button class="btn sec grow" data-a="testconn">Test Connection</button>' +
      '<div class="conn-status" style="margin-top:10px"><span class="conn-dot ' + (S.connOk ? "ok" : "err") + '"></span><span>' + (S.connOk ? "Connected" : "Not connected") + '</span></div>' +
      '</div>';

    h += '<div class="card">' +
      versionsHTML() +
      '</div><div class="card">' +
      '<h3>&#9888;&#65039; Danger Zone</h3>' +
      '<button class="btn danger grow" data-a="reset">Reset All Data</button>' +
      '</div>';

    view.innerHTML = h;
  }

  // ---------------------------------------------------------------- event delegation (attached ONCE)
  view.addEventListener("click", function (e) {
    var b = e.target.closest("[data-a]");
    if (!b) return;
    var a = b.dataset.a;

    if (a === "setupgo") {
      var n = ($("#setupname") || {}).value || "";
      if (!n.trim()) return toast("Please enter a name.");
      S.phoneName = n.trim();
      save();
      toast("Welcome, " + S.phoneName + "!");
      // Request notification permissions after phone name is set
      window.FbpNative.ensurePermissions().then(function (granted) {
        S.notifGranted = granted;
        save();
        if (tab === "live") rerender();
      });
      startPolling();
      rerender();
    } else if (a === "allownotif") {
      window.FbpNative.ensurePermissions().then(function (granted) {
        S.notifGranted = granted;
        save();
        toast(granted ? "Notifications enabled!" : "Still blocked. Check phone settings.");
        rerender();
      });
    } else if (a === "testnotif") {
      window.FbpNative.ensurePermissions().then(function (granted) {
        S.notifGranted = granted;
        save();
        if (!granted) { toast("Permission denied. Enable in phone settings."); return; }
        window.FbpNative.notify("\u{1F514} Test", "This is a test notification from Focus Buddy Parent.");
        toast("Test notification sent.");
      });
    } else if (a === "unmute") {
      S.muteUntil = 0;
      save();
      toast("Notifications unmuted.");
      rerender();
    } else if (a === "mute") {
      var opts = (window.FBP || {}).MUTE_OPTIONS || [];
      var m = opts[+b.dataset.i];
      if (!m) return;
      S.muteUntil = Date.now() + m.ms;
      save();
      toast("Muted for " + m.label.toLowerCase() + ".");
      rerender();
    } else if (a === "mutecustom") {
      openSheet('<h2>Custom Mute Duration <button class="close" data-x>&times;</button></h2>' +
        '<div class="field"><label>Minutes</label><input id="mutemin" type="number" min="1" max="1440" placeholder="e.g. 90"></div>' +
        '<button class="btn grow" data-c="gomute">Mute</button>', function (s) {
          s.querySelector("[data-x]").onclick = closeSheet;
          s.querySelector("[data-c=gomute]").onclick = function () {
            var mins = parseInt($("#mutemin", s).value, 10);
            if (!mins || mins < 1) return toast("Enter a valid number of minutes.");
            S.muteUntil = Date.now() + mins * 60000;
            save(); closeSheet();
            toast("Muted for " + mins + " minutes.");
            rerender();
          };
          setTimeout(function () { $("#mutemin", s).focus(); }, 50);
        });
    } else if (a === "addtime") {
      var mins = +b.dataset.min;
      doControl({ action: "add_time", minutes: mins });
    } else if (a === "addtimecustom") {
      var mins2 = parseInt($("#custommin").value, 10);
      if (!mins2 || mins2 < 1) return toast("Enter minutes (1-120).");
      doControl({ action: "add_time", minutes: mins2 });
    } else if (a === "addtask") {
      voiceAddTask();
    } else if (a === "addtaskgo") {
      var name = ($("#newtask") || {}).value || "";
      if (!name.trim()) return toast("Type a task first.");
      doControl({ action: "add_task", name: name.trim() });
    } else if (a === "remtimeline") {
      openReminders();
    } else if (a === "remindnow") {
      var words = ($("#remindwords") || {}).value || "";
      doControl({ action: "remind_now", words: words.trim() || undefined });
    } else if (a === "remindat") {
      var time = ($("#remindtime") || {}).value || "";
      if (!time) return toast("Pick a time.");
      var words2 = ($("#remindwords") || {}).value || "";
      doControl({ action: "remind_at", time: time, words: words2.trim() || undefined });
    } else if (a === "pickroutine") {
      var rt = LIB.routines[+b.dataset.i];
      if (rt) { pick = rt.tasks.slice(); pickRoutine = rt.name; pickDue = (($("#startdue") || {}).value) || pickDue; rerender(); }
    } else if (a === "picktask") {
      var tn = b.dataset.n, ix = pick.indexOf(tn);
      if (ix >= 0) pick.splice(ix, 1); else pick.push(tn);
      pickRoutine = "";
      b.classList.toggle("sel", ix < 0);
      var sg = $("[data-a=startgo]");
      if (sg) sg.innerHTML = "&#9654; Start Session (" + pick.length + ")";
    } else if (a === "startgo") {
      if (!pick.length) return toast("Pick a routine or some tasks first.");
      var due = (($("#startdue") || {}).value) || "";
      if (!confirm("Start a session on the tablet with " + pick.length + " task" + (pick.length === 1 ? "" : "s") + (due ? " done by " + due : " (no done-by time)") + "? A session that is running now is replaced.")) return;
      doControl({ action: "start_session", tasks: pick.slice(), due: due || undefined, routine: pickRoutine || undefined });
      pick = []; pickRoutine = ""; pickDue = "";
      rerender();
    } else if (a === "editlib") {
      // v1.3.2 (owner 12-09 19:32): always edit the newest saved list from the PC, never a list that did not load
      libLoaded = false;
      loadLib().then(function () { if (libLoaded) openLibEditor(); else toast("Can't reach the PC right now. Try again in a moment."); });
    } else if (a === "endsession") {
      if (confirm("End Alex's session now?")) doControl({ action: "end_session" });
    } else if (a === "saveserver") {
      S.cfg.cloudflare.url = ($("#setcfurl") || {}).value || "";
      S.cfg.cloudflare.appKey = ($("#setcfkey") || {}).value || "";
      S.cfg.lan = ($("#setlan") || {}).value || "";
      S.cfg.tailscale = ($("#settail") || {}).value || "";
      S.cfg.password = ($("#setpass") || {}).value || "";
      var pn = ($("#setphonename") || {}).value || "";
      if (pn.trim()) S.phoneName = pn.trim();
      save();
      toast("Server settings saved.");
      poll();
      rerender();
    } else if (a === "testconn") {
      doTestConnection();
    } else if (a === "reset") {
      if (confirm("Erase all data on this phone? (Server settings, mute state, alert history)")) {
        S = fresh();
        save();
        toast("Reset. Please set your name again.");
        rerender();
      }
    }
  });

  // ---------------------------------------------------------------- v1.3.0 (owner 12-04 06:38): saved tasks, routines, start a session
  var LIB = { tasks: [], routines: [] };
  var libLoaded = false;
  var pick = [], pickRoutine = "", pickDue = "";
  async function loadLib() {
    try {
      var j = await apiGet("/api/focus/library");
      var nl = { tasks: j.tasks || [], routines: j.routines || [] };
      var changed = !libLoaded || JSON.stringify(nl) !== JSON.stringify(LIB);
      LIB = nl;
      libLoaded = true;
      if (changed && tab === "controls" && modal.classList.contains("hidden")) rerender();
    } catch (e) { /* offline - keep what we have */ }
  }
  function startHTML() {
    var h = '<div class="section-label">Start a Session</div><div class="card" style="margin-bottom:20px">';
    if (LIB.routines.length) {
      h += '<p class="muted" style="margin-bottom:6px">Routines</p><div class="chips">';
      LIB.routines.forEach(function (r, i) { h += '<button class="chip' + (pickRoutine === r.name ? ' sel' : '') + '" data-a="pickroutine" data-i="' + i + '">' + esc(r.name) + '</button>'; });
      h += '</div>';
    }
    var all = LIB.tasks.slice();
    pick.forEach(function (n) { if (all.indexOf(n) < 0) all.push(n); });
    if (all.length) {
      h += '<p class="muted" style="margin:10px 0 6px">Tasks</p><div class="chips">';
      all.forEach(function (n) { h += '<button class="chip' + (pick.indexOf(n) >= 0 ? ' sel' : '') + '" data-a="picktask" data-n="' + esc(n) + '">' + esc(n) + '</button>'; });
      h += '</div>';
    } else if (!LIB.routines.length) {
      h += '<p class="muted">No saved tasks yet. Tap "Edit saved tasks &amp; routines" to add some.</p>';
    }
    h += '<div class="row" style="margin-top:10px"><span class="muted">Done by</span><input id="startdue" type="time" value="' + esc(pickDue) + '" style="flex:1"></div>' +
      '<div class="row" style="margin-top:10px"><button class="btn grow" data-a="startgo">&#9654; Start Session (' + pick.length + ')</button></div>' +
      '<div class="row" style="margin-top:8px"><button class="btn sec grow" data-a="editlib">Edit saved tasks &amp; routines</button></div></div>';
    return h;
  }
  function openLibEditor() {
    var ed = { tasks: LIB.tasks.slice(), routines: LIB.routines.map(function (r) { return { name: r.name, tasks: r.tasks.slice() }; }) };
    function lines(v) { return String(v || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean); }
    function grab(s) {
      ed.tasks = lines($("#libtasks", s).value);
      ed.routines = $$("[data-rt]", s).map(function (el) { return { name: $(".rtname", el).value.trim(), tasks: lines($(".rttasks", el).value) }; });
    }
    function draw() {
      var h = '<h2>Saved tasks &amp; routines</h2>' +
        '<p class="muted" style="margin:8px 0 6px">Saved tasks (one per line)</p><textarea id="libtasks" rows="6">' + esc(ed.tasks.join("\n")) + '</textarea>';
      ed.routines.forEach(function (r, i) {
        h += '<div class="card" data-rt="' + i + '" style="margin-top:12px"><div class="row"><input class="rtname" placeholder="Routine name (e.g. Morning routine)" value="' + esc(r.name) + '" style="flex:1"><button class="btn small sec" data-rtdel="' + i + '">Remove</button></div>' +
          '<p class="muted" style="margin:8px 0 6px">Tasks in this routine (one per line)</p><textarea class="rttasks" rows="4">' + esc(r.tasks.join("\n")) + '</textarea>' +
          '<p class="muted" style="margin:8px 0 6px">Or tap saved tasks to add or remove them</p><div class="chips">' + ed.tasks.map(function (t) { return '<button class="chip' + (r.tasks.indexOf(t) >= 0 ? ' sel' : '') + '" data-rtpick="' + i + '" data-n="' + esc(t) + '">' + esc(t) + '</button>'; }).join("") + '</div></div>';
      });
      h += '<div class="row" style="margin-top:12px"><button class="btn sec grow" data-libadd>+ Add routine</button></div>' +
        '<div class="row" style="margin-top:12px"><button class="btn sec grow" data-libx>Cancel</button><button class="btn grow" data-libsave>Save</button></div>';
      openSheet(h, function (s) {
        $("[data-libadd]", s).onclick = function () { grab(s); ed.routines.push({ name: "", tasks: [] }); draw(); };
        $$("[data-rtdel]", s).forEach(function (bt) { bt.onclick = function () { grab(s); ed.routines.splice(+bt.dataset.rtdel, 1); draw(); }; });
        $("[data-libx]", s).onclick = closeSheet;
        $$("[data-rtpick]", s).forEach(function (bt) {
          bt.onclick = function () {
            var ta = $("[data-rt='" + bt.dataset.rtpick + "'] .rttasks", s), cur = lines(ta.value), n = bt.dataset.n, k = cur.indexOf(n);
            if (k >= 0) cur.splice(k, 1); else cur.push(n);
            ta.value = cur.join("\n");
            bt.classList.toggle("sel", k < 0);
          };
        });
        $("[data-libsave]", s).onclick = async function () {
          grab(s);
          if (ed.routines.some(function (r) { return !r.name && r.tasks.length; })) return toast("Give each routine a name.");
          try {
            var r = await apiPost("/api/focus/library", { tasks: ed.tasks, routines: ed.routines.filter(function (x) { return x.name; }) });
            LIB = { tasks: r.tasks || [], routines: r.routines || [] };
            libLoaded = true;
            closeSheet();
            toast("Saved.");
            rerender();
          } catch (e) { toast(e.message || "Try saving again."); }
        }
      });
    }
    draw();
  }

  // v1.3.1 (owner 12-09 07:13): reminder timeline - drag a dot along the line or pick a new time to move a reminder
  function remTime(ms) { return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
  function hhmm(ms) { var d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
  function remLabel(r) {
    if (r.kind === "parent") return "Your reminder" + (r.text ? ": " + r.text : "");
    return (r.kind === "final" ? "Last check-in" : "Check-in") + (r.task ? ": " + r.task : "");
  }
  function openReminders() {
    var st = S.lastState || {};
    var rems = (st.reminders || []).filter(function (r) { return r.at > Date.now(); }).map(function (r) { return { at: r.at, kind: r.kind, task: r.task, text: r.text }; });
    var end = st.due ? Date.parse(st.due) : 0;
    function move(i, to) {
      var r = rems[i];
      to = Math.round(to);
      if (end && to > end - 5000) to = end - 5000;
      if (!r || to < Date.now() + 60000 || Math.abs(to - r.at) < 30000) { draw(); return; }
      doControl({ action: "move_reminder", from: r.at, to: to });
      (st.reminders || []).forEach(function (x) { if (x.at === r.at) x.at = to; });
      r.at = to;
      rems.sort(function (a, b) { return a.at - b.at; });
      draw();
    }
    function draw() {
      var t0 = Date.now(), t1 = Math.max(end, t0 + 600000);
      rems.forEach(function (r) { if (r.at > t1) t1 = r.at; });
      var h = '<h2>&#9200; Reminder timeline</h2><p class="muted">Drag a dot along the line, or pick a new time below. Bestie plans new check-ins each time ' + esc(st.child || "Alex") + ' moves to the next task.</p>';
      h += '<div class="tl"><div class="tl-line"></div><span class="tl-now">now</span><span class="tl-end">' + remTime(t1) + '</span>';
      rems.forEach(function (r, i) { h += '<div class="tl-dot ' + esc(r.kind) + (i % 2 ? ' lo' : '') + '" data-i="' + i + '" style="left:' + (100 * (r.at - t0) / (t1 - t0)).toFixed(2) + '%"><span>' + remTime(r.at) + '</span></div>'; });
      h += '</div>';
      rems.forEach(function (r, i) { h += '<div class="tl-row"><input type="time" data-ti="' + i + '" value="' + hhmm(r.at) + '"><span class="name">' + esc(remLabel(r)) + '</span></div>'; });
      if (!rems.length) h += '<p class="muted">No reminders planned right now.</p>';
      h += '<div class="row" style="margin-top:12px"><button class="btn sec grow" data-tlx>Done</button></div>';
      openSheet(h, function (s) {
        var box = $(".tl", s);
        $$(".tl-dot", s).forEach(function (d) {
          d.addEventListener("pointerdown", function (e) {
            e.preventDefault();
            d.setPointerCapture(e.pointerId);
            d.classList.add("drag");
            var rect = box.getBoundingClientRect(), i = +d.dataset.i, at = rems[i].at;
            d.onpointermove = function (ev) {
              at = t0 + Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) * (t1 - t0);
              d.style.left = (100 * (at - t0) / (t1 - t0)) + "%";
              d.firstChild.textContent = remTime(at);
            };
            d.onpointerup = function () {
              d.onpointermove = d.onpointerup = null;
              move(i, Math.round((at - 3000) / 60000) * 60000 + 3000);
            };
          });
        });
        $$("[data-ti]", s).forEach(function (inp) {
          inp.onchange = function () {
            var i = +inp.dataset.ti, p = inp.value.split(":");
            if (p.length < 2) return;
            var d = new Date(rems[i].at);
            d.setHours(+p[0], +p[1]);
            move(i, d.getTime());
          };
        });
        $("[data-tlx]", s).onclick = closeSheet;
      });
    }
    draw();
  }

  async function doTestConnection() {
    toast("Testing connection...");
    try {
      var r = await apiGet("/api/focus/state");
      toast("Connected! Got state: " + (r && r.currentTask ? "current task = " + r.currentTask : "ok"));
    } catch (e) {
      toast("Failed: " + (e.message || "unknown error"));
    }
  }

  async function doControl(body) {
    try {
      var r = await apiPost("/api/focus/control", body);
      // v1.2.0: response is {ok, id, message} - show message in toast
      toast(r && r.message ? r.message : "Sent: " + body.action);
      setTimeout(poll, 1000);
    } catch (e) {
      toast(e.message || "Failed to send command.");
    }
  }

  async function voiceAddTask() {
    try {
      var said = await window.FbpNative.listen("What task should Alex do?");
      if (said) {
        var inp = $("#newtask");
        if (inp) inp.value = said.trim();
        doControl({ action: "add_task", name: said.trim() });
      }
    } catch (e) {
      toast(e.message || "Voice input failed.");
    }
  }

  // ---------------------------------------------------------------- test API
  window.__app = {
    state: function () {
      return {
        phoneName: S.phoneName,
        muteUntil: S.muteUntil,
        isMuted: isMuted(),
        connOk: S.connOk,
        lastState: S.lastState,
        lastPoll: S.lastPoll,
        lastAlertId: S.lastAlertId,
        notifGranted: S.notifGranted,
        cfg: S.cfg,
        LIB: LIB,
        pick: pick,
        pickRoutine: pickRoutine
      };
    }
  };

  // ---------------------------------------------------------------- init
  function init() {
    // Create notification channel once at startup
    window.FbpNative.initNotifications();

    if (needsSetup()) {
      show("live");
    } else {
      // Check notification permission status
      window.FbpNative.checkNotifPermission().then(function (granted) {
        S.notifGranted = granted;
        save();
        if (tab === "live") rerender();
      });
      startPolling();
      show("live");
    }
  }
  init();
})();
