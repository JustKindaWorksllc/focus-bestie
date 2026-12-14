/* Focus Buddy parent page - web version for iPhone / iPad (owner 2026-12-10 12:58). Loaded after profile.js, before data.js.
   1. Server: the friend's key is the part of the link after /api/focus/web/ - every call goes to this same site with it.
   2. Names: the shared parent page says "Alex" and "Sunny" - a friend's page shows the friend's own child and buddy names.
      "What should she do?" and "Remind Her" use the child's name instead (boys too).
   3. Beta: a beta family's page shows "Beta access until <date>" at the top (Grok 2026-12-13).
   4. Help + Feedback (owner 2026-12-13 20:43): "?" opens short how-to steps; "Feedback" sends a note to the team.
   5. Buddy (owner 2026-12-14 09:37): a prompt to copy into the parent's own AI, then upload 1-4 cartoon pictures as the
      child's own buddy (POST /api/focus/avatar/custom), or go back to the picked buddy.
   6. Share (owner 2026-12-14 16:06): the Server card is hidden (the web page always uses this site). Settings gets a Share
      card: a QR code / link for the child's tablet or phone (POST /api/focus/links), and QR / Text / Email / Copy for the
      second parent, who uses this same parent link (owner 16:07). QR codes: qrcode.js (qrcode-generator, MIT). */
(function () {
  var m = location.pathname.match(/\/api\/focus\/web\/([A-Za-z0-9_-]{16,64})\//);
  window.FOCUS_SYNC = m ? { cloudflare: { url: location.origin, appKey: m[1] } } : null;

  var W = window.FOCUS_WEB || {};
  var child = W.name || "your child";
  var buddy = W.buddy || "";
  function fix(s) {
    s = s.replace(/Alex/g, child);
    if (buddy) s = s.replace(/Sunny/g, buddy);
    s = s.replace(/What should she do\?/g, "What should " + child + " do?");
    s = s.replace(/Remind Her\b/g, "Remind " + child);
    return s;
  }
  var NAMES = /Alex|Sunny|What should she do|Remind Her/;
  var realConfirm = window.confirm.bind(window);
  window.confirm = function (msg) { return realConfirm(fix(String(msg))); };
  var realAlert = window.alert.bind(window);
  window.alert = function (msg) { return realAlert(fix(String(msg))); };

  function walk(node) {
    if (node.nodeType === 3) {
      if (NAMES.test(node.nodeValue)) {
        var v = fix(node.nodeValue);
        if (v !== node.nodeValue) node.nodeValue = v;
      }
      return;
    }
    if (node.nodeType === 1) {
      if (node.placeholder && NAMES.test(node.placeholder)) node.placeholder = fix(node.placeholder);
      for (var c = node.firstChild; c; c = c.nextSibling) walk(c);
    }
  }
  function betaBar() {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(W.beta_until || "");
    if (!m) return;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    var bar = document.createElement("div");
    bar.id = "beta-until";
    bar.style.cssText = "background:#ece9ff;color:#4b3cc4;font:700 14px system-ui,sans-serif;text-align:center;padding:6px 10px";
    bar.textContent = "Beta access until " + d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    document.body.insertBefore(bar, document.body.firstChild);
  }
  var HELP = [
    ["1. Add your child's tasks", "Controls > Edit saved tasks & routines. Type the usual tasks, one per line (like \"Brush teeth\"), and group them into routines (like \"After school\")."],
    ["2. Set up your child's device", "Easiest: Settings > Share > Show a QR code to scan, and point the camera on your child's tablet or phone at it. Or open your child's link there. Then add it to the home screen. iPhone or iPad (Safari): Share > Add to Home Screen. Android (Chrome): the \u22ee menu at the top right > Install app (or Add to Home screen, or Install and create shortcut), then pick Install. Their buddy talks with them there."],
    ["3. Your child can start on their own", "No grown-up needed. Your child taps Start Focus Session and just tells their buddy what they need to get done and how long they have (like \"math and reading, I have 45 minutes\"). The buddy makes the list, keeps the time and checks in until it's done."],
    ["4. Or start one for them", "Controls > Start a Session. Tap saved tasks or a routine, pick a Done by time, then Start Session. The buddy walks your child through each task."],
    ["5. Watch how it's going (if you want)", "The Live tab shows the task your child is on and how they're doing."],
    ["6. Send a reminder", "Controls > Remind Now sends one right away. You can also pick a time for later."],
    ["Add the other parent or a device", "Settings > Share. Show a QR code for your child's tablet or phone to scan, or send this parent page to the other parent by text or email (you both use the same parent page)."],
    ["App deleted or a new device?", "Settings > Share > Show a QR code to scan shows your child's link again. If a device was lost, tap Make a new link: the old link stops working."],
    ["Questions or ideas?", "Tap Feedback at the top. We read every note."]
  ];
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function sheet(html) {
    var o = document.getElementById("pw-sheet");
    if (!o) {
      o = document.createElement("div");
      o.id = "pw-sheet";
      o.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:300;display:flex;align-items:flex-end;justify-content:center";
      o.addEventListener("click", function (e) { if (e.target === o) o.remove(); });
      document.body.appendChild(o);
    }
    o.innerHTML = '<div style="background:#fff;width:100%;max-width:560px;max-height:85vh;overflow:auto;border-radius:18px 18px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom));font:15px/1.45 system-ui,sans-serif;color:#222">' + html +
      '<button id="pw-close" style="margin-top:14px;width:100%;padding:12px;border:0;border-radius:12px;background:#eee;font:700 15px system-ui,sans-serif">Close</button></div>';
    document.getElementById("pw-close").onclick = function () { o.remove(); };
    return o;
  }
  function showHelp() {
    sheet('<h2 style="margin:0 0 10px;font-size:1.2rem">How it works</h2>' + HELP.map(function (h) {
      return '<p style="margin:0 0 10px"><b>' + esc(fix(h[0])) + '</b><br>' + esc(fix(h[1])) + '</p>';
    }).join("") +
      '<h3 style="margin:18px 0 4px;font-size:1rem">Delete our data</h3><p style="margin:0 0 8px">Ask us to delete everything we keep about your family. We do it within 10 business days, and then the app stops working for your child.</p>' +
      '<div id="pw-del-msg" style="min-height:1.3em;margin-bottom:6px;font-weight:700"></div>' +
      '<button id="pw-del" style="width:100%;padding:10px;border:2px solid #c0392b;border-radius:12px;background:#fff;color:#c0392b;font:700 14px system-ui,sans-serif">Ask us to delete our family\'s data</button>');
    var del = document.getElementById("pw-del"), dmsg = document.getElementById("pw-del-msg");
    if (!window.FOCUS_SYNC) { del.style.display = "none"; return; }
    del.onclick = function () {
      if (!realConfirm("Ask the Focus Buddy team to delete all of your family's data? After that the app stops working for your child.")) return;
      del.disabled = true;
      fetch(location.origin + "/api/focus/delete-request", { method: "POST", headers: { "Content-Type": "application/json", "x-jkw-app-key": window.FOCUS_SYNC.cloudflare.appKey }, body: JSON.stringify({ confirm: true }) })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          if (!x.ok) { del.disabled = false; dmsg.style.color = "#c0392b"; dmsg.textContent = x.d.error || "Something went wrong. Please try again."; return; }
          dmsg.style.color = "#1e8449"; dmsg.textContent = "Got it (request " + x.d.id + "). We'll delete your family's data by " + x.d.due + ".";
        })
        .catch(function () { del.disabled = false; dmsg.style.color = "#c0392b"; dmsg.textContent = "Can't reach the server right now. Please try again."; });
    };
  }
  function showFeedback() {
    sheet('<h2 style="margin:0 0 6px;font-size:1.2rem">Send us feedback</h2><p style="margin:0 0 10px">What works, what doesn\'t, what you wish it did. It goes straight to the team.</p>' +
      '<textarea id="pw-fb" maxlength="2000" style="width:100%;min-height:120px;box-sizing:border-box;padding:10px;border:2px solid #d9d4ff;border-radius:12px;font:15px system-ui,sans-serif"></textarea>' +
      '<div id="pw-fb-msg" style="min-height:1.3em;margin-top:6px;font-weight:700"></div>' +
      '<button id="pw-fb-send" style="width:100%;padding:12px;border:0;border-radius:12px;background:#6c5ce7;color:#fff;font:700 15px system-ui,sans-serif">Send</button>');
    var btn = document.getElementById("pw-fb-send"), msg = document.getElementById("pw-fb-msg");
    btn.onclick = function () {
      var text = document.getElementById("pw-fb").value.trim();
      if (text.length < 3) { msg.style.color = "#c0392b"; msg.textContent = "Please write a little first."; return; }
      btn.disabled = true;
      fetch(location.origin + "/api/focus/feedback", { method: "POST", headers: { "Content-Type": "application/json", "x-jkw-app-key": window.FOCUS_SYNC.cloudflare.appKey }, body: JSON.stringify({ text: text }) })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          btn.disabled = false;
          if (!x.ok) { msg.style.color = "#c0392b"; msg.textContent = x.d.error || "Something went wrong. Please try again."; return; }
          document.getElementById("pw-fb").value = "";
          msg.style.color = "#1e8449"; msg.textContent = "Thank you! We got it.";
        })
        .catch(function () { btn.disabled = false; msg.style.color = "#c0392b"; msg.textContent = "Can't reach the server right now. Please try again."; });
    };
  }
  var BUDDY_PROMPT = "Create a friendly cartoon character for my child's focus helper app. Style: [bright 3D cartoon / storybook / anime / pixel art]. Character: [a kid, an animal, a robot, a superhero...] with [hair or fur color], wearing [outfit], who loves [favorite things]. Rules: one character, whole body standing, facing forward and centered, big friendly eyes, plain white background, no text, no logos, not based on a real person or a photo. Then make 3 more pictures of the exact same character in the same style and outfit: 1) listening, head tilted and curious; 2) talking, mouth open mid-word; 3) cheering, arms up with a big smile.";
  var BUDDY_STATES = [["idle", "Main picture (needed)"], ["listening", "Listening (optional)"], ["talking", "Talking (optional)"], ["cheering", "Cheering (optional)"]];
  function buddyMsg(ok, text) { var m = document.getElementById("pw-bd-msg"); m.style.color = ok ? "#1e8449" : "#c0392b"; m.textContent = text; }
  function buddyPost(path, body) {
    return fetch(location.origin + path, { method: "POST", headers: { "x-jkw-app-key": window.FOCUS_SYNC.cloudflare.appKey }, body: body })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); });
  }
  function showBuddy() {
    var inputs = BUDDY_STATES.map(function (s) {
      return '<label style="display:block;margin:8px 0 2px;font-weight:700">' + s[1] + '</label><input type="file" id="pw-bd-' + s[0] + '" accept="image/png,image/jpeg,image/webp" style="width:100%">';
    }).join("");
    sheet('<h2 style="margin:0 0 6px;font-size:1.2rem">Make your own buddy</h2>' +
      '<p style="margin:0 0 8px">You can make a one-of-a-kind buddy with any AI picture app you like (ChatGPT, Gemini, or another).</p>' +
      '<p style="margin:0 0 8px">1. Copy this prompt and paste it into your AI app. Change the words in [brackets] to describe a character your kid will love - their favorite colors, animals, outfits or hobbies:</p>' +
      '<textarea id="pw-bd-prompt" readonly style="width:100%;min-height:150px;box-sizing:border-box;padding:10px;border:2px solid #d9d4ff;border-radius:12px;font:14px system-ui,sans-serif">' + esc(BUDDY_PROMPT) + '</textarea>' +
      '<button id="pw-bd-copy" style="width:100%;margin-top:6px;padding:10px;border:0;border-radius:12px;background:#ece9ff;color:#4b3cc4;font:700 15px system-ui,sans-serif">Copy</button>' +
      '<p style="margin:12px 0 0">2. Save the pictures and add them here. Cartoons only, please - no photos of real people. PNG, JPG or WebP, 2 MB each at most.</p>' + inputs +
      '<div id="pw-bd-msg" style="min-height:1.3em;margin-top:8px;font-weight:700"></div>' +
      '<button id="pw-bd-send" style="width:100%;padding:12px;border:0;border-radius:12px;background:#6c5ce7;color:#fff;font:700 15px system-ui,sans-serif">Use these pictures</button>' +
      '<button id="pw-bd-reset" style="width:100%;margin-top:8px;padding:10px;border:0;border-radius:12px;background:#fff;color:#4b3cc4;font:700 14px system-ui,sans-serif;text-decoration:underline">Go back to the buddy we picked</button>');
    document.getElementById("pw-bd-copy").onclick = function () {
      var t = document.getElementById("pw-bd-prompt");
      var done = function () { buddyMsg(true, "Copied!"); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(BUDDY_PROMPT).then(done, function () { t.select(); document.execCommand("copy"); done(); });
      else { t.select(); document.execCommand("copy"); done(); }
    };
    var send = document.getElementById("pw-bd-send");
    send.onclick = function () {
      var fd = new FormData(), n = 0;
      BUDDY_STATES.forEach(function (s) { var f = document.getElementById("pw-bd-" + s[0]).files[0]; if (f) { fd.append(s[0], f); n++; } });
      if (!document.getElementById("pw-bd-idle").files[0]) { buddyMsg(false, "Please add the main picture first."); return; }
      send.disabled = true; buddyMsg(true, "Uploading...");
      buddyPost("/api/focus/avatar/custom", fd).then(function (x) {
        send.disabled = false;
        if (!x.ok) { buddyMsg(false, x.d.error || "Something went wrong. Please try again."); return; }
        buddyMsg(true, "Done! Open " + child + "'s page again to see the new buddy.");
      }).catch(function () { send.disabled = false; buddyMsg(false, "Can't reach the server right now. Please try again."); });
    };
    document.getElementById("pw-bd-reset").onclick = function () {
      if (!realConfirm("Go back to the buddy you picked when you joined?")) return;
      buddyPost("/api/focus/avatar/custom/reset", null).then(function (x) {
        if (!x.ok) { buddyMsg(false, x.d.error || "Something went wrong. Please try again."); return; }
        buddyMsg(true, "Done! Open " + child + "'s page again to see the buddy.");
      }).catch(function () { buddyMsg(false, "Can't reach the server right now. Please try again."); });
    };
  }
  function shareMsg(ok, text) { var m = document.getElementById("pw-sh-msg"); if (m) { m.style.color = ok ? "#1e8449" : "#c0392b"; m.textContent = text; } }
  function parentUrl() { return location.origin + "/api/focus/web/" + window.FOCUS_SYNC.cloudflare.appKey + "/parent/"; }
  function parentText() {
    return "Here's our Focus Buddy parent page for " + child + ": " + parentUrl() + "\n\nOpen it on your phone, then add it to your home screen (iPhone: Share > Add to Home Screen. Android: the \u22ee menu > Install app).";
  }
  function withQr(cb) {
    if (window.qrcode) { cb(); return; }
    var sc = document.createElement("script");
    sc.src = "qrcode.js";
    sc.onload = cb;
    sc.onerror = function () { shareMsg(false, "Can't load the QR code right now. Please try again."); };
    document.head.appendChild(sc);
  }
  function showQr(title, text, url) {
    withQr(function () {
      var q = window.qrcode(0, "M");
      q.addData(url);
      q.make();
      sheet('<h2 style="margin:0 0 6px;font-size:1.2rem">' + esc(title) + '</h2><p style="margin:0 0 10px">' + esc(text) + '</p>' +
        '<div style="text-align:center;background:#fff;padding:8px">' + q.createSvgTag({ cellSize: 6, margin: 3 }) + '</div>');
    });
  }
  function copyText(t, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, function () { shareMsg(false, "Couldn't copy. Press and hold to copy instead."); });
    else shareMsg(false, "Couldn't copy on this phone.");
  }
  function linksPost(path) {
    return fetch(location.origin + path, { method: "POST", headers: { "x-jkw-app-key": window.FOCUS_SYNC.cloudflare.appKey } })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); });
  }
  function kidLink(cb) {
    linksPost("/api/focus/links").then(function (x) {
      if (!x.ok) { shareMsg(false, x.d.error || "Something went wrong. Please try again."); return; }
      if (x.d.kid_path) { cb(location.origin + x.d.kid_path); return; }
      newKid("We don't keep " + child + "'s link for families who joined before December 14, so make a new one.", cb);
    }).catch(function () { shareMsg(false, "Can't reach the server right now. Please try again."); });
  }
  function newKid(why, cb) {
      sheet('<h2 style="margin:0 0 6px;font-size:1.2rem">Make a new link for ' + esc(child) + '</h2>' +
        '<p style="margin:0 0 10px">' + esc(why) + ' The old link on ' + esc(child) + '\'s device stops working, so open the new one there (scan the QR code) and add it to the home screen again.</p>' +
        '<button id="pw-sh-new" style="width:100%;padding:12px;border:0;border-radius:12px;background:#6c5ce7;color:#fff;font:700 15px system-ui,sans-serif">Make a new link</button>');
      document.getElementById("pw-sh-new").onclick = function () {
        linksPost("/api/focus/links/new-kid").then(function (y) {
          if (!y.ok) { shareMsg(false, y.d.error || "Something went wrong. Please try again."); return; }
          cb(location.origin + y.d.kid_path);
        }).catch(function () { shareMsg(false, "Can't reach the server right now. Please try again."); });
      };
  }
  function shareCard() {
    var view = document.getElementById("view");
    if (!view || !window.FOCUS_SYNC) return;
    var server = null;
    Array.prototype.forEach.call(view.querySelectorAll(".card"), function (c) {
      var h = c.querySelector("h3");
      if (h && /Server/.test(h.textContent)) server = c;
    });
    if (!server) return;
    server.style.display = "none";
    if (document.getElementById("pw-share")) return;
    var card = document.createElement("div");
    card.className = "card";
    card.id = "pw-share";
    card.innerHTML = '<h3>&#128242; Share</h3>' +
      '<p class="muted" style="margin-bottom:10px">Put the app on ' + esc(child) + '\'s tablet or phone, or add the other parent.</p>' +
      '<p style="margin:0 0 6px;font-weight:700">' + esc(child) + '\'s tablet or phone</p>' +
      '<button class="btn grow" id="pw-sh-kid-qr">Show a QR code to scan</button><div style="height:8px"></div>' +
      '<div class="row"><button class="btn sec small grow" id="pw-sh-kid-send">Send ' + esc(child) + '\'s link</button><button class="btn sec small grow" id="pw-sh-kid-new">Make a new link</button></div>' +
      '<p style="margin:14px 0 6px;font-weight:700">The other parent (same parent page)</p>' +
      '<button class="btn grow" id="pw-sh-par-qr">Show a QR code to scan</button><div style="height:8px"></div>' +
      '<div class="row"><button class="btn sec small grow" id="pw-sh-par-text">Text</button><button class="btn sec small grow" id="pw-sh-par-mail">Email</button><button class="btn sec small grow" id="pw-sh-par-copy">Copy link</button></div>' +
      '<div id="pw-sh-msg" style="min-height:1.3em;margin-top:8px;font-weight:700"></div>';
    server.parentNode.insertBefore(card, server);
    document.getElementById("pw-sh-kid-qr").onclick = function () {
      kidLink(function (url) { showQr("Scan on " + child + "'s device", "Open the camera on " + child + "'s tablet or phone and point it at this code. Open the link, then add it to the home screen.", url); });
    };
    document.getElementById("pw-sh-kid-send").onclick = function () {
      kidLink(function (url) {
        var t = "Here's " + child + "'s Focus Buddy link. Open it on " + child + "'s tablet or phone and add it to the home screen: " + url;
        var o = document.getElementById("pw-sheet");
        if (o) o.remove();
        if (navigator.share) navigator.share({ title: "Focus Buddy", text: t }).catch(function () {});
        else copyText(url, function () { shareMsg(true, "Link copied. Paste it into a message to " + child + "'s device."); });
      });
    };
    document.getElementById("pw-sh-kid-new").onclick = function () {
      newKid("Use this if " + child + "'s device was lost or replaced.", function (url) { showQr("Scan on " + child + "'s device", "Open the camera on " + child + "'s tablet or phone and point it at this code. Open the link, then add it to the home screen.", url); });
    };
    document.getElementById("pw-sh-par-qr").onclick = function () {
      showQr("Scan on the other parent's phone", "Point their phone's camera at this code to open this parent page, then add it to their home screen.", parentUrl());
    };
    document.getElementById("pw-sh-par-text").onclick = function () { location.href = "sms:?&body=" + encodeURIComponent(parentText()); };
    document.getElementById("pw-sh-par-mail").onclick = function () {
      location.href = "mailto:?subject=" + encodeURIComponent("Our Focus Buddy parent page") + "&body=" + encodeURIComponent(parentText());
    };
    document.getElementById("pw-sh-par-copy").onclick = function () { copyText(parentUrl(), function () { shareMsg(true, "Copied!"); }); };
  }
  function helpButtons() {
    var top = document.getElementById("top");
    if (!top || document.getElementById("pw-btns")) return;
    var box = document.createElement("div");
    box.id = "pw-btns";
    box.style.cssText = "position:absolute;right:12px;top:12px;display:flex;gap:8px";
    var b = "border:0;border-radius:16px;padding:6px 12px;background:rgba(255,255,255,.22);color:#fff;font:700 14px system-ui,sans-serif";
    box.innerHTML = '<button id="pw-help" style="' + b + '" aria-label="Help">?</button>' + (window.FOCUS_SYNC ? '<button id="pw-buddy" style="' + b + '">Buddy</button><button id="pw-feedback" style="' + b + '">Feedback</button>' : "");
    top.appendChild(box);
    document.getElementById("pw-help").onclick = showHelp;
    if (window.FOCUS_SYNC) document.getElementById("pw-feedback").onclick = showFeedback;
    if (window.FOCUS_SYNC) document.getElementById("pw-buddy").onclick = showBuddy;
  }
  function start() {
    betaBar();
    helpButtons();
    document.title = fix(document.title);
    walk(document.body);
    shareCard();
    new MutationObserver(function (muts) {
      muts.forEach(function (mu) {
        if (mu.type === "characterData") walk(mu.target);
        mu.addedNodes.forEach(walk);
      });
      shareCard();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
