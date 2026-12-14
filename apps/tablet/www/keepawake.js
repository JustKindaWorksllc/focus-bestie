(function () {
  "use strict";

  let held = false;
  let sentinel = null;
  const IDLE_MS = 30 * 60 * 1000;
  let lastActive = Date.now();
  let lastSig = "";

  function isSessionActive() {
    try {
      return typeof S !== "undefined" ? S && S.session && S.session.active === true : false;
    } catch (e) {
      return false;
    }
  }

  function sessionSig() {
    try {
      const s = S.session;
      return [s.active ? 1 : 0, s.lastSaid || "", s.lastInteractAt || 0, s.checkinCount || 0, s.nextCheckinAt || 0,
        s.currentTaskId || "", (s.tasks || []).filter(t => t.done).length].join("|");
    } catch (e) {
      return "";
    }
  }

  function markActive() { lastActive = Date.now(); }

  function doLock() {
    const plugins = window.Capacitor && window.Capacitor.Plugins;
    if (plugins && plugins.KeepAwake) {
      return plugins.KeepAwake.keepAwake();
    }
    if (navigator.wakeLock) {
      return navigator.wakeLock.request("screen").then(lock => { sentinel = lock; });
    }
    return Promise.reject(new Error("No keep-awake mechanism available"));
  }

  function doRelease() {
    const plugins = window.Capacitor && window.Capacitor.Plugins;
    if (plugins && plugins.KeepAwake) {
      return plugins.KeepAwake.allowSleep();
    }
    if (sentinel) {
      const s = sentinel;
      sentinel = null;
      return s.release();
    }
    return Promise.resolve();
  }

  function check() {
    const sig = sessionSig();
    if (sig !== lastSig) { lastSig = sig; markActive(); }
    const active = isSessionActive() && Date.now() - lastActive < IDLE_MS;
    if (active && !held) {
      held = true;
      doLock().catch(err => {
        console.warn("FocusKeepAwake lock failed:", err);
        held = false;
      });
    } else if (!active && held) {
      held = false;
      doRelease().catch(err => {
        console.warn("FocusKeepAwake release failed:", err);
      });
    }
  }

  ["pointerdown", "touchstart", "keydown"].forEach(name => document.addEventListener(name, () => { markActive(); check(); }, true));

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      held = false;
      markActive();
      check();
    }
  });

  setInterval(check, 2000);
  check();

  window.FocusKeepAwake = { check, isHeld: () => held };
})();
