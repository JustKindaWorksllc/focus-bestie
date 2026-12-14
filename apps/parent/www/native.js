/* Focus Buddy Parent v1.2.1 phone helpers.
   - notify(title, body)       local notification via Capacitor LocalNotifications (channel "focus-alerts", int id)
   - initNotifications()       create the "focus-alerts" channel once at startup
   - ensurePermissions()       check + request notification display permission
   - checkNotifPermission()    returns true/false for current permission state
   - startForeground()         start Android foreground service (id 7001, retry without smallIcon)
   - stopForeground()          stop it
   - listen(prompt)            speech -> text (Capacitor SpeechRecognition or Web Speech API)
   - openUrl(url)              open in browser/Custom Tab
   - syncTargets(cfg)          FOCUS_SYNC cloudflare -> Settings LAN/Tailscale -> FOCUS_SYNC tailscale/lan
   - apiFetch(cfg, path, opts) tries targets in order, returns Response
   v1.2.1: FOCUS_SYNC support (X-JKW-App-Key header), away-from-home connection.
   Tests: window.__fakeVoice for voice, window.__fakeFetch for API responses. */
(function () {
  "use strict";
  const plugins = () => (window.Capacitor && window.Capacitor.Plugins) || {};
  const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

  // ---------------------------------------------------------------- notification id (32-bit int, persisted)
  var NOTIF_ID_KEY = "focusBuddyParent.notifId";
  function nextNotifId() {
    var id = parseInt(localStorage.getItem(NOTIF_ID_KEY) || "999", 10);
    id++;
    if (id >= 2000000000) id = 1000;
    localStorage.setItem(NOTIF_ID_KEY, String(id));
    return id;
  }

  // ---------------------------------------------------------------- channel + permissions
  async function initNotifications() {
    var LN = plugins().LocalNotifications;
    if (isNative() && LN) {
      try {
        await LN.createChannel({
          id: "focus-alerts",
          name: "Focus Buddy alerts",
          importance: 5,
          visibility: 1,
          vibration: true
        });
      } catch (e) { /* channel may already exist */ }
    }
  }

  async function checkNotifPermission() {
    var LN = plugins().LocalNotifications;
    if (isNative() && LN) {
      try {
        var p = await LN.checkPermissions();
        return p.display === "granted";
      } catch (e) { return false; }
    }
    return true; // non-native: assume granted
  }

  async function ensurePermissions() {
    var LN = plugins().LocalNotifications;
    if (isNative() && LN) {
      try {
        var p = await LN.checkPermissions();
        if (p.display !== "granted") {
          p = await LN.requestPermissions();
        }
        return p.display === "granted";
      } catch (e) { return false; }
    }
    return true;
  }

  // ---------------------------------------------------------------- notify
  async function notify(title, body) {
    var LN = plugins().LocalNotifications;
    if (isNative() && LN) {
      try {
        var id = nextNotifId();
        await LN.schedule({
          notifications: [{
            id: id,
            title: title || "Focus Buddy",
            body: body || "",
            channelId: "focus-alerts"
          }]
        });
        return;
      } catch (e) { /* fall through to Web Notification */ }
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title || "Focus Buddy", { body: body || "" });
    }
  }

  // ---------------------------------------------------------------- foreground service
  async function startForeground() {
    var FS = plugins().ForegroundService;
    if (!isNative() || !FS) return;
    try {
      await FS.startForegroundService({
        id: 7001,
        title: "Focus Buddy is watching",
        body: "Alex's alerts will show up here",
        smallIcon: "ic_launcher_foreground",
        silent: true
      });
    } catch (e) {
      try {
        await FS.startForegroundService({
          id: 7001,
          title: "Focus Buddy is watching",
          body: "Alex's alerts will show up here",
          silent: true
        });
      } catch (e2) { /* give up silently */ }
    }
  }

  async function stopForeground() {
    var FS = plugins().ForegroundService;
    if (!isNative() || !FS) return;
    try { await FS.stopForegroundService(); } catch (e) { /* */ }
  }

  // ---------------------------------------------------------------- voice
  async function listen(prompt) {
    if (Array.isArray(window.__fakeVoice)) return window.__fakeVoice.shift() || "";
    var SR = plugins().SpeechRecognition;
    if (isNative() && SR) {
      var a = await SR.available();
      if (!a || !a.available) throw new Error("Speech recognition not available.");
      var p = await SR.checkPermissions();
      if (p.speechRecognition !== "granted") p = await SR.requestPermissions();
      if (p.speechRecognition !== "granted") throw new Error("Microphone permission denied.");
      var r = await SR.start({ language: "en-US", maxResults: 1, prompt: prompt || "Speak now", partialResults: false, popup: true });
      return ((r && r.matches) || [])[0] || "";
    }
    var W = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (W) {
      return new Promise(function (res, rej) {
        var rec = new W(); rec.lang = "en-US"; rec.maxAlternatives = 1;
        rec.onresult = function (e) { res(e.results[0][0].transcript); };
        rec.onerror = function (e) { rej(new Error("Voice: " + e.error)); };
        rec.start();
      });
    }
    throw new Error("Voice input not available.");
  }

  // ---------------------------------------------------------------- browser
  async function openUrl(url) {
    var B = plugins().Browser;
    if (isNative() && B) return B.open({ url: url });
    window.open(url, "_blank");
  }

  // ---------------------------------------------------------------- connectivity (v1.2.1: FOCUS_SYNC support)
  function syncTargets(cfg) {
    var baked = window.FOCUS_SYNC || null;
    var targets = [];
    var seen = new Set();
    function add(name, base, headers) {
      var b = String(base || "").replace(/\/+$/, "");
      if (!b || seen.has(b)) return;
      seen.add(b);
      targets.push({ name: name, base: b, headers: headers || {} });
    }

    var authHeaders = {};
    if (cfg && cfg.password) authHeaders["Authorization"] = "Basic " + btoa("focus:" + cfg.password);

    if (baked) {
      // (a) FOCUS_SYNC cloudflare with X-JKW-App-Key + CF-Access headers
      var cf = baked.cloudflare;
      if (cf && cf.url) {
        var h = {};
        if (cf.appKey) h["X-JKW-App-Key"] = cf.appKey;
        if (cf.clientId) h["CF-Access-Client-Id"] = cf.clientId;
        if (cf.clientSecret) h["CF-Access-Client-Secret"] = cf.clientSecret;
        add("cloudflare", cf.url, h);
      }
      // (b) phone's own Settings addresses (LAN / Tailscale with Basic auth)
      add("lan", cfg && cfg.lan, authHeaders);
      add("tailscale", cfg && cfg.tailscale, authHeaders);
      // (c) FOCUS_SYNC tailscale and lan with X-JKW-App-Key + Basic auth
      var jkwHeaders = Object.assign({}, authHeaders);
      if (baked.cloudflare && baked.cloudflare.appKey) jkwHeaders["X-JKW-App-Key"] = baked.cloudflare.appKey;
      add("baked-tailscale", baked.tailscale && baked.tailscale.url, jkwHeaders);
      add("baked-lan", baked.lan && baked.lan.url, jkwHeaders);
    } else {
      // FOCUS_SYNC is null: behave exactly as before (v1.2.0)
      var cf2 = (cfg && cfg.cloudflare) || {};
      if (cf2.url) {
        var h2 = {};
        if (cf2.appKey) h2["X-JKW-App-Key"] = cf2.appKey;
        if (cf2.clientId) h2["CF-Access-Client-Id"] = cf2.clientId;
        if (cf2.clientSecret) h2["CF-Access-Client-Secret"] = cf2.clientSecret;
        add("cloudflare", cf2.url, h2);
      }
      add("lan", cfg && cfg.lan, authHeaders);
      add("tailscale", cfg && cfg.tailscale, authHeaders);
    }
    return targets;
  }

  async function apiFetch(cfg, path, opts) {
    if (typeof window.__fakeFetch === "function") return window.__fakeFetch(path, opts);
    var targets = syncTargets(cfg);
    if (!targets.length) throw new Error("No server configured. Go to Settings and add a server URL.");
    var lastErr = null;
    for (var i = 0; i < targets.length; i++) {
      var t = targets[i];
      try {
        var headers = Object.assign({}, t.headers, (opts && opts.headers) || {});
        var r = await fetch(t.base + path, Object.assign({}, opts || {}, { headers: headers }));
        if ((r.status === 401 || r.status === 403) && i < targets.length - 1) {
          lastErr = new Error("Auth failed (" + r.status + ") on " + t.name);
          continue;
        }
        return r;
      } catch (e) {
        lastErr = e;
        if (i < targets.length - 1) continue;
        throw e;
      }
    }
    throw lastErr || new Error("All servers unreachable.");
  }

  window.FbpNative = {
    notify: notify,
    initNotifications: initNotifications,
    ensurePermissions: ensurePermissions,
    checkNotifPermission: checkNotifPermission,
    startForeground: startForeground,
    stopForeground: stopForeground,
    listen: listen,
    openUrl: openUrl,
    syncTargets: syncTargets,
    apiFetch: apiFetch,
    isNative: isNative,
    nextNotifId: nextNotifId
  };
})();
