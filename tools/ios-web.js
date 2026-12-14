/* Focus Bestie web version for iPhone / iPad Safari (owner 2026-12-10). Loaded after profile.js, before data.js.
   1. Server: the friend's key is the part of the link after /api/focus/web/ - every call goes to this same site with it.
   2. Names: a new profile starts with the friend's name and buddy name (from profile.js) and no home-network server.
   3. Recording: iPhones can't record webm/ogg - a mimeType the browser can't record is dropped (it records mp4).
   4. Sound: iPhones only let sound start after a tap - one sound element and one AudioContext are unlocked
      on the first tap and reused for every line, beep and recording. */
(function () {
  var m = location.pathname.match(/\/api\/focus\/web\/([A-Za-z0-9_-]{16,64})\//);
  window.FOCUS_SYNC = m ? { cloudflare: { url: location.origin, appKey: m[1] } } : null;

  try {
    var W = window.FOCUS_WEB || {};
    var saved = JSON.parse(localStorage.getItem("focusBuddy.v1") || "null");
    if (!saved) {
      localStorage.setItem("focusBuddy.v1", JSON.stringify({
        v: 1,
        settings: { server: "", password: "", childName: W.name || "Friend", buddyName: W.buddy || "Bestie" },
        log: [], pendingSync: [], connStatus: "unknown", lastCommandId: ""
      }));
    } else if (saved.settings) {  // opened before the profile had its names: take them once (a name the user typed stays)
      var changed = false;
      if (W.name && saved.settings.childName === "Friend") { saved.settings.childName = W.name; changed = true; }
      if (W.buddy && (!saved.settings.buddyName || saved.settings.buddyName === "Bestie")) { saved.settings.buddyName = W.buddy; changed = true; }
      if (changed) localStorage.setItem("focusBuddy.v1", JSON.stringify(saved));
    }
  } catch (e) { /* private mode: the app keeps its own defaults */ }

  if (window.MediaRecorder) {
    var MR = window.MediaRecorder;
    var WebRecorder = function (stream, opts) {
      if (opts && opts.mimeType && !MR.isTypeSupported(opts.mimeType)) {
        opts = Object.assign({}, opts);
        delete opts.mimeType;
      }
      return new MR(stream, opts);
    };
    WebRecorder.prototype = MR.prototype;
    WebRecorder.isTypeSupported = function (t) { return MR.isTypeSupported(t); };
    window.MediaRecorder = WebRecorder;
  }

  var AC = window.AudioContext || window.webkitAudioContext;
  var sharedCtx = null;
  function getCtx() {
    if (!sharedCtx && AC) {
      sharedCtx = new AC();
      sharedCtx.close = function () { return Promise.resolve(); };  // shared: the app's close() must not end it
    }
    return sharedCtx;
  }
  if (AC) {
    var WebAudioContext = function () {
      var c = getCtx();
      if (c.state === "suspended") c.resume().catch(function () {});
      return c;
    };
    WebAudioContext.prototype = AC.prototype;
    window.AudioContext = WebAudioContext;
    window.webkitAudioContext = WebAudioContext;
  }

  var RealAudio = window.Audio;
  var shared = null;
  var unlocked = false;
  var SILENT = "data:audio/wav;base64,UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA";
  function sharedAudio() {
    if (!shared) {
      shared = new RealAudio();
      shared.setAttribute("playsinline", "");
    }
    return shared;
  }
  function unlock() {
    var c = getCtx();
    if (c && c.state === "suspended") c.resume().catch(function () {});
    if (unlocked) return;
    var a = sharedAudio();
    if (!a.paused) { unlocked = true; return; }
    a.src = SILENT;
    var p = a.play();
    if (p && p.then) p.then(function () { unlocked = true; }).catch(function () {});
    else unlocked = true;
  }
  ["touchend", "click", "keydown"].forEach(function (ev) { document.addEventListener(ev, unlock, true); });
  window.Audio = function (src) {
    var a = sharedAudio();
    try { a.pause(); } catch (e) {}
    a.onplaying = null; a.onended = null; a.onerror = null;
    if (src !== undefined) a.src = src;
    return a;
  };
  window.Audio.prototype = RealAudio.prototype;
})();
