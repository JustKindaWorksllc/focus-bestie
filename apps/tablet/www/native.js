/* Focus Buddy v1.4.4 phone helpers.
   - listen(prompt)       speech -> text (Capacitor SpeechRecognition or Web Speech API) - NOT used for Alex's answers
   - recordAudio(maxSeconds) -> Blob (MediaRecorder + silence detection via AudioContext/AnalyserNode)
   - stopRecording()      stop the active recorder
   - focusFetch(cfg, path, opts) -> fetch with Cloudflare/LAN/Tailscale fallback
   - openUrl(url)         open in browser
   - notify(title, body)  local notification */
(function(){
"use strict";
const plugins = () => (window.Capacitor && window.Capacitor.Plugins) || {};
const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

async function listen(prompt) {
  if (Array.isArray(window.__fakeVoice)) return window.__fakeVoice.shift() || "";
  const SR = plugins().SpeechRecognition;
  if (isNative() && SR) {
    const a = await SR.available();
    if (!a || !a.available) throw new Error("Speech recognition not available.");
    let p = await SR.checkPermissions();
    if (p.speechRecognition !== "granted") p = await SR.requestPermissions();
    if (p.speechRecognition !== "granted") throw new Error("Microphone permission denied.");
    const r = await SR.start({ language: "en-US", maxResults: 1, prompt: prompt || "Speak now", partialResults: false, popup: true });
    return ((r && r.matches) || [])[0] || "";
  }
  const W = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (W) {
    return new Promise((res, rej) => {
      const r = new W(); r.lang = "en-US"; r.maxAlternatives = 1;
      r.onresult = e => res(e.results[0][0].transcript);
      r.onerror = e => rej(new Error("Voice: " + e.error));
      r.start();
    });
  }
  throw new Error("Voice input not available.");
}

/* v1.4.3: recordAudio(maxSeconds) with silence detection.
   - Records up to maxSeconds.
   - Also stops after 1.5s of continuous silence, but ONLY after the user has started talking (RMS > 0.02).
     (v1.4.28, owner 12-13 18:21: was 2.5 s - too long a wait after she stops talking)
   - Uses AudioContext + AnalyserNode on the same stream, measuring RMS every 100ms.
   - Closes the AudioContext when recording ends. */
function recordAudio(maxSeconds) {
  maxSeconds = maxSeconds || 15;
  return new Promise((resolve, reject) => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      reject(new Error("Audio recording not available."));
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
      const chunks = [];
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/ogg";
      const rec = new MediaRecorder(stream, { mimeType: mime });

      // --- Silence detection via AudioContext + AnalyserNode ---
      let audioCtx = null;
      let analyser = null;
      let rmsInterval = null;
      let hasStartedTalking = false;
      let silenceMs = 0;
      const SILENCE_THRESHOLD = 0.02;
      const SILENCE_DURATION = 1500; // 1.5 seconds
      const CHECK_INTERVAL = 100;   // 100ms

      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          audioCtx = new AC();
          if (audioCtx.state === "suspended") {
            audioCtx.resume().catch(() => {});
          }
          const source = audioCtx.createMediaStreamSource(stream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 2048;
          source.connect(analyser);
        }
      } catch(e) {
        audioCtx = null;
        analyser = null;
      }

      if (analyser) {
        const bufSize = analyser.fftSize;
        const buf = new Float32Array(bufSize);
        rmsInterval = setInterval(() => {
          if (!analyser) return;
          try {
            analyser.getFloatTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < bufSize; i++) sum += buf[i] * buf[i];
            const rms = Math.sqrt(sum / bufSize);
            if (rms > SILENCE_THRESHOLD) {
              hasStartedTalking = true;
              silenceMs = 0;
            } else if (hasStartedTalking) {
              silenceMs += CHECK_INTERVAL;
              if (silenceMs >= SILENCE_DURATION) {
                if (rec.state === "recording") rec.stop();
              }
            }
          } catch(e) { /* ignore */ }
        }, CHECK_INTERVAL);
      }

      function cleanup() {
        if (rmsInterval) { clearInterval(rmsInterval); rmsInterval = null; }
        if (audioCtx) { try { audioCtx.close(); } catch(e) {} audioCtx = null; }
        analyser = null;
      }

      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        cleanup();
        resolve(new Blob(chunks, { type: mime }));
      };
      rec.onerror = e => {
        stream.getTracks().forEach(t => t.stop());
        cleanup();
        reject(new Error("Recording error: " + (e.error || "unknown")));
      };
      rec.start();
      const to = setTimeout(() => { if (rec.state === "recording") rec.stop(); }, maxSeconds * 1000);
      rec._stop = () => { clearTimeout(to); if (rec.state === "recording") rec.stop(); };
      window.__activeRecorder = rec;
    }).catch(e => reject(new Error("Microphone access denied: " + e.message)));
  });
}

function stopRecording() {
  if (window.__activeRecorder && window.__activeRecorder._stop) {
    window.__activeRecorder._stop();
    window.__activeRecorder = null;
  }
}

function syncTargets(cfg) {
  const baked = window.FOCUS_SYNC || {};
  const targets = [];
  const seen = new Set();
  const add = (name, base, headers) => {
    const b = String(base || "").replace(/\/+$/, "");
    if (!b || seen.has(b)) return;
    seen.add(b);
    targets.push({ name: name, base: b, headers: headers || {} });
  };
  const cf = baked.cloudflare;
  if (cf && cf.url && cf.appKey) {
    const headers = { "X-JKW-App-Key": cf.appKey };
    if (cf.clientId) headers["CF-Access-Client-Id"] = cf.clientId;
    if (cf.clientSecret) headers["CF-Access-Client-Secret"] = cf.clientSecret;
    add("cloudflare", cf.url, headers);
  }
  const tailHeaders = {};
  if (cf && cf.appKey) tailHeaders["X-JKW-App-Key"] = cf.appKey;
  if (cfg && cfg.password) tailHeaders["Authorization"] = "Basic " + btoa("focus:" + cfg.password);
  add("lan", cfg && cfg.server, tailHeaders);
  add("tailscale", baked.tailscale && baked.tailscale.url, tailHeaders);
  return targets;
}

async function focusFetch(cfg, path, opts) {
  if (!isNative() && window.location.protocol === "file:") {
    throw new Error("Server not reachable from this browser (file:// origin). Open the app in the APK or on the same network.");
  }
  const targets = syncTargets(cfg);
  if (!targets.length) throw new Error("Set the server address in Settings first.");
  let lastErr = null;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    try {
      const headers = Object.assign({}, t.headers, (opts && opts.headers) || {});
      const r = await fetch(t.base + path, Object.assign({}, opts || {}, { headers: headers }));
      if ((r.status === 401 || r.status === 403) && i < targets.length - 1) {
        lastErr = new Error("Auth failed (" + r.status + ")");
        continue;
      }
      return r;
    } catch (e) {
      lastErr = e;
      if (i < targets.length - 1) continue;
    }
  }
  throw lastErr || new Error("Server unreachable.");
}

async function openUrl(url) {
  const B = plugins().Browser;
  if (isNative() && B) return B.open({ url: url });
  window.open(url, "_blank");
}

async function notify(title, body) {
  const LN = plugins().LocalNotifications;
  if (isNative() && LN) {
    try {
      await LN.notify({ title: title || "Focus Bestie", body: body || "", id: Date.now() });
      return;
    } catch (e) { /* fall through */ }
  }
  console.log("[notify]", title, body);
}

window.FocusNative = { listen: listen, recordAudio: recordAudio, stopRecording: stopRecording, focusFetch: focusFetch, syncTargets: syncTargets, openUrl: openUrl, notify: notify, isNative: isNative };
})();
