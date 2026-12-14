"""Focus Buddy voice API - TTS prefetch + plan/talk endpoints.
Mounted from agents/orgapi.py.  Imports _auth, DATA_DIR, transcribe, add_alert from focus_buddy."""
import asyncio
import base64
import hashlib
import json
import os
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool

from . import focus_buddy

# Re-export what the test_brain.py scenario test expects when it does:
#   sys.modules['brain'] = m  ;  brain.llm_json, brain.parse_now, ...
from .focus_buddy import _auth, DATA_DIR, transcribe, add_alert, log_event  # noqa: F401

# ------------------------------------------------------------------ constants (from brain.py)
VLLM_URL = os.environ.get("FOCUS_LLM_URL", "http://127.0.0.1:8000/v1/chat/completions")  # any OpenAI-style chat server
VLLM_MODEL = "qwen36"
LLM_TIMEOUT = 20

# ------------------------------------------------------------------ regexes & word lists (from brain.py)
_TIME_RE = re.compile(
    r"(?:(a bit|a little|just)\s+before|by|before|until|till|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|p\.m\.|a\.m\.)?"
    r"|(?:in|within)\s+(\d{1,3})\s*(min|minutes|hour|hours|hr)", re.I)

DISTRESS = re.compile(
    r"\b(hate myself|kill myself|want to die|wanna die|hurt myself|cut myself|nobody loves me|"
    r"i'?m scared|someone hurt|he hurt me|she hurt me|i'?m bleeding|i got hurt|can'?t breathe|"
    r"emergency|help me)\b", re.I)

DONE_RE = re.compile(
    r"\b(done|finished|i did it|did it|complete|completed|all set|ready|i'?m out|check it off|"
    r"took (a|my) shower|showered|changed|cleaned( it)? up|yes i did|yep did|got it done)\b", re.I)
NOT_RE = re.compile(
    r"\b(not done|not yet|almost|haven'?t|didn'?t|still|not finished|nearly)\b", re.I)
STUCK_RE = re.compile(
    r"\b(stuck|can'?t find|don'?t know how|i can'?t|too hard|help|confused|where is|overwhelm)\b", re.I)
BREAK_RE = re.compile(
    r"\b(break|tired|rest|later|in a minute|one minute|5 minutes|five minutes)\b", re.I)

PLAN_SYS = """You turn what a child (or her parent) says into her evening to-do list.
Return JSON: {"tasks": [{"title": "...", "noun": "...", "emoji": "..."}], "due": "HH:MM or null", "minutes": [numbers]}
Rules:
- One task per thing to do, in the order said. Short kid-friendly titles, 1-4 words, start with a verb if natural
  ("Take a shower", "Change into pajamas", "Clean up your room"). Never invent tasks that were not said.
- "noun": the task as a short noun phrase that fits "How's ___ going?" and "___ is done!" ("your shower",
  "changing clothes", "cleaning your room", "feeding the dog").
- "emoji": one fitting emoji per task.
- "due": the time everything must be done by, 24-hour HH:MM. It is evening: "8" means 20:00. "a bit before 8" = 19:45.
  "in 45 minutes" = now + 45 min. If no time was said, null - never guess a time.
- "minutes": rough minutes each task usually takes for a kid (shower 15, change 5, clean room 15), same order.
- Ignore filler words and side chatter."""

CHECK_SYS = """You are the calm, kind voice of a tablet helper for a child with ADHD.
She is working through her evening list. Classify what she just said about her CURRENT task and reply.
Return JSON: {"intent": "done|progress|stuck|break|other_task_done|off_topic|unclear", "done_task": "task title or null", "say": "..."}
intent meanings (check other_task_done FIRST): other_task_done = she says she finished a task from "Still to do" that is
NOT the current task - even if the current task is still going (put that task's exact title in done_task);
done = the current task is finished; progress = working on it / not finished; stuck = needs help or
can't do it; break = wants a short break; off_topic = talking about something else; unclear = can't tell.
"say" rules: 1-2 short sentences, under 25 words, plain literal words (no sarcasm, idioms or hidden meaning), warm,
never scold, never compare her to anyone, never ask personal questions. Talk ONLY about the current task, never the next one. Always end by pointing back to the current task.
If stuck, give ONE tiny next step ("Grab your towel first."). If off_topic, briefly acknowledge then steer back.
Do not say "great job" for unfinished work. Do not mention time unless given."""

# ------------------------------------------------------------------ model functions (ported from brain.py, unchanged behaviour)

def llm_json(system: str, user: str, max_tokens: int = 400) -> dict | None:
    body = {"model": VLLM_MODEL, "temperature": 0.2, "max_tokens": max_tokens,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {"type": "json_object"}, "chat_template_kwargs": {"enable_thinking": False}}
    try:
        import urllib.request
        req = urllib.request.Request(VLLM_URL, json.dumps(body).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=LLM_TIMEOUT) as r:
            txt = json.loads(r.read())["choices"][0]["message"]["content"]
        txt = re.sub(r"^```(json)?|```$", "", txt.strip()).strip()
        return json.loads(txt)
    except Exception as e:
        print("llm fail:", e, file=sys.stderr)
        return None


def parse_now(s: str | None) -> datetime:
    try:
        return datetime.fromisoformat(s).replace(tzinfo=None) if s else datetime.now()
    except ValueError:
        return datetime.now()


def fix_due(hhmm: str | None, now: datetime) -> str | None:
    """'8:00' said in the evening means 20:00. Returns HH:MM (24h) that is after now, or None."""
    if not hhmm:
        return None
    m = re.match(r"^(\d{1,2}):?(\d{2})?$", str(hhmm).strip())
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2) or 0)
    if h > 23 or mi > 59:
        return None
    t = now.replace(hour=h, minute=mi, second=0, microsecond=0)
    if t <= now and h < 12 and (t + timedelta(hours=12)) > now:
        t += timedelta(hours=12)
    if t <= now:
        return None
    return t.strftime("%H:%M")


def _strip_filler(text: str) -> str:
    """Strip filler words and common prepositions for bare-number matching."""
    return re.sub(r"\b(at|by|before|around|like|um|uh|maybe|oh)\b", "", text, flags=re.I).strip(" .,!? \t")


_DIGITS_TIME = re.compile(r"(?<![\d:])(\d{1,2})[ .]?([0-5]\d)(?![\d:])\s*(a\.?\s?m\b\.?|p\.?\s?m\b\.?|m\b\.?)?", re.I)


def _digits_time(text: str, now: datetime) -> str | None:
    """'720 AM', '728M.', '7 20', '0720' -> HH:MM. Whisper often drops the colon (owner 2026-12-10 06:33)."""
    for mc in _DIGITS_TIME.finditer(text):
        h, mi = int(mc.group(1)), int(mc.group(2))
        ap = re.sub(r"[^ap]", "", (mc.group(3) or "").lower())
        if h > 23 or (h > 12 and ap):
            continue
        if ap == "p" and h < 12:
            h += 12
        if ap == "a" and h == 12:
            h = 0
        t = fix_due(f"{h}:{mi:02d}", now)
        if t:
            return t
    return None


def rule_due(text: str, now: datetime) -> str | None:
    m = _TIME_RE.search(text)
    if not (m and m.group(5)):
        t = _digits_time(text, now)
        if t:
            return t
    if m:
        if m.group(5):
            n = int(m.group(5))
            mins = n * 60 if m.group(6).lower().startswith(("h",)) else n
            return (now + timedelta(minutes=mins)).strftime("%H:%M")
        h, mi = int(m.group(2)), int(m.group(3) or 0)
        ap = (m.group(4) or "").lower().replace(".", "")
        if ap == "pm" and h < 12:
            h += 12
        t = fix_due(f"{h}:{mi:02d}", now)
        if t and m.group(1):  # "a bit before 8" -> 7:45
            tt = datetime.strptime(t, "%H:%M") - timedelta(minutes=15)
            t = tt.strftime("%H:%M")
        return t

    # --- fallback 1: digits ---
    m2 = re.search(r"\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|o'?clock)?(?=\W|$)", text, re.I)
    if m2:
        h, mi, ap = int(m2.group(1)), m2.group(2), (m2.group(3) or "").lower().replace(".", "")
        has_min = mi is not None
        has_ampm = ap in ("am", "pm") or ap.startswith("o")
        if not has_min and not has_ampm:
            # accept only if the whole text (stripped of filler) is just that number
            cleaned = _strip_filler(text)
            if cleaned != m2.group(1):
                return None
        if ap == "pm" and h < 12:
            h += 12
        t = fix_due(f"{h}:{mi if mi else '00'}", now)
        return t

    # --- fallback 2: words ---
    WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
             "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12}
    MINS = {"oh five": 5, "ten": 10, "fifteen": 15, "twenty": 20, "three zero": 30,
            "thirty": 30, "forty": 40, "forty five": 45, "fifty": 50, "fifty five": 55,
            "o'clock": 0}
    text_lower = text.lower().replace("-", " ")
    m3 = re.search(
        r"\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)"
        r"(?:\s+(oh five|fifteen|twenty|thirty|forty five|forty|fifty five|fifty|o'?clock))?\b"
        r"(?:\s*(am|pm|a\.m\.|p\.m\.))?",
        text_lower)
    if m3:
        h = WORDS[m3.group(1)]
        mi_word = m3.group(2)
        ap = (m3.group(3) or "").lower().replace(".", "")
        has_min = mi_word is not None
        has_ampm = ap in ("am", "pm")
        if not has_min and not has_ampm:
            cleaned = _strip_filler(text)
            if cleaned != m3.group(1):
                return None
        mi = MINS.get(mi_word.replace("-", " "), 0) if mi_word else 0
        if ap == "pm" and h < 12:
            h += 12
        t = fix_due(f"{h}:{mi:02d}", now)
        return t

    return None


def rule_tasks(text: str) -> list[str]:
    t = _TIME_RE.sub(" ", text)
    t = re.sub(r"\b(i need to|i have to|i've got to|i gotta|need to|have to|she needs to|go|and then|then|also|"
               r"everything|all|done|finished|it all)\b", ",", t, flags=re.I)
    parts = [p.strip(" .,!?") for p in re.split(r",|\band\b|\.|;", t)]
    out = []
    for p in parts:
        if len(p) >= 3 and p.lower() not in ("i", "um", "uh", "ok", "okay"):
            out.append(p[0].upper() + p[1:])
    return out[:12]


def do_plan(d: dict) -> dict:
    text = (d.get("text") or "").strip()
    now = parse_now(d.get("now"))
    prior = d.get("tasks") or []
    if not text:
        return {"tasks": prior, "due": d.get("due"), "need": "tasks",
                "say": "What do you need to get done tonight?"}
    if is_distress(text):
        return {"tasks": prior, "due": d.get("due"), "need": None, "alert_parent": True, "intent": "distress",
                "say": "Thank you for telling me. I'm getting your mom or dad right now. You're not in trouble."}
    j = llm_json(PLAN_SYS, f"Time now: {now.strftime('%H:%M')}\nShe said: {text}")
    source = "llm"
    if j and isinstance(j.get("tasks"), list):
        tasks = []
        mins = j.get("minutes") or []
        for i, t in enumerate(j["tasks"]):
            title = (t.get("title") if isinstance(t, dict) else str(t)) or ""
            if title.strip():
                noun = (t.get("noun") if isinstance(t, dict) else "") or title.strip().lower()
                tasks.append({"title": title.strip()[:40], "noun": noun.strip()[:40],
                              "emoji": (t.get("emoji") if isinstance(t, dict) else "") or "",
                              "minutes": int(mins[i]) if i < len(mins) and str(mins[i]).isdigit() else None})
        said_time = bool(re.search(
            r"\d|o'?clock|minute|hour|(one|two|three|four|five|six|seven|eight|nine|ten|"
            r"eleven|twelve|thirty|fifteen|forty|half|quarter|noon|bedtime)", text, re.I))
        due = (fix_due(j.get("due"), now) if said_time else None) or rule_due(text, now)
    else:
        source = "rules"
        tasks = [{"title": t, "noun": t.lower(), "emoji": "", "minutes": None} for t in rule_tasks(text)]
        due = rule_due(text, now)
    seen = {t.get("title", "").lower() for t in prior}
    tasks = list(prior) + [t for t in tasks if t["title"].lower() not in seen]
    for i, t in enumerate(tasks):
        t.setdefault("id", f"t{i + 1}")
        t["id"] = t.get("id") or f"t{i + 1}"
    due = due or d.get("due")
    m_rel = _TIME_RE.search(text)
    in_minutes = None
    if m_rel and m_rel.group(5):
        n_rel = int(m_rel.group(5))
        in_minutes = n_rel * 60 if m_rel.group(6).lower().startswith("h") else n_rel
    elif d.get("in_minutes") and due == d.get("due"):
        try:
            in_minutes = int(d.get("in_minutes"))
        except (TypeError, ValueError):
            in_minutes = None
    if not tasks:
        return {"tasks": [], "due": due, "in_minutes": in_minutes, "need": "tasks", "source": source,
                "say": "I didn't catch the jobs. What do you need to get done?"}
    if not due:
        return {"tasks": tasks, "due": due, "in_minutes": in_minutes, "need": "due", "source": source,
                "say": "Got it. What time does it all need to be done by?"}
    names = ", ".join(t["title"].lower() for t in tasks[:-1])
    names = (names + " and " if names else "") + tasks[-1]["title"].lower()
    first = tasks[0]["title"][0].lower() + tasks[0]["title"][1:]
    return {"tasks": tasks, "due": due, "in_minutes": in_minutes, "need": None, "source": source,
            "say": f"Okay! {len(tasks)} things by {pretty(due)}: {names}. First: {first}."}


def pretty(hhmm: str) -> str:
    return datetime.strptime(hhmm, "%H:%M").strftime("%I:%M").lstrip("0")


def is_distress(text: str) -> bool:
    return bool(DISTRESS.search(text or ""))


def checkin_interval(due_dt: datetime | None, now: datetime, left: int, ignored: int) -> int:
    if ignored:
        return 60
    if not due_dt or left <= 0:
        return 300
    share = max((due_dt - now).total_seconds(), 0) / left
    return int(min(max(share / 3, 180), 600))


def nn(t: dict) -> str:
    return t.get("noun") or t.get("title", "").lower()


def ask_line(title: str, n: int) -> str:
    lines = [f"How's {title} going?", f"Checking in. Are you still on {title}?",
             f"How is {title} coming along?"]
    return lines[n % len(lines)]


def do_checkin(d: dict) -> dict:
    now = parse_now(d.get("now"))
    tasks = d.get("tasks") or []
    done_ids = set(d.get("done") or [t["id"] for t in tasks if t.get("done")])
    todo = [t for t in tasks if t.get("id") not in done_ids]
    cur = next((t for t in todo if t.get("id") == d.get("current")), todo[0] if todo else None)
    heard = (d.get("heard") or "").strip()
    ignored = int(d.get("ignored") or 0)
    asks = int(d.get("asks") or 0)
    due = fix_due(d.get("due"), now) if d.get("due") else None
    due_dt = datetime.combine(now.date(), datetime.strptime(due, "%H:%M").time()) if due else None
    mins_left = int((due_dt - now).total_seconds() // 60) if due_dt else None
    out = {"intent": None, "advance": False, "done_task": None, "next": None, "say": "", "firmness": 0,
           "alert_parent": False, "all_done": False, "next_checkin_sec": 300, "mins_left": mins_left}

    if not cur:
        out.update(all_done=True, intent="all_done", say="Everything is done! Awesome work tonight.")
        return out
    if heard and is_distress(heard):
        out.update(intent="distress", alert_parent=True, next_checkin_sec=0,
                   say="Thank you for telling me. I'm letting your mom or dad know right now. You're not in trouble.")
        return out

    if not heard:
        firm = min(ignored, 3)
        name = (d.get("name") or "").strip()
        title = nn(cur)
        say = [ask_line(title, asks),
               f"{name + ', ' if name else ''}{ask_line(title, asks)}",
               f"{name + ', ' if name else ''}I need an answer, please. Are you done with {title}?",
               f"{name + ', ' if name else ''}please come back to the tablet and tell me about {title}."][firm]
        if mins_left is not None and 0 < mins_left <= 10 and firm == 0:
            say += f" {mins_left} minutes left for everything."
        out.update(intent="ask", say=say, firmness=firm, alert_parent=ignored >= 4,
                   next_checkin_sec=checkin_interval(due_dt, now, len(todo), ignored))
        return out

    intent, done_title, say = None, None, ""
    if DONE_RE.search(heard) and not NOT_RE.search(heard) and len(heard.split()) <= 8:
        intent = "done"
    else:
        lst = "\n".join(f"- {t['title']}" for t in todo)
        j = llm_json(CHECK_SYS, f"Current task: {cur['title']}\nStill to do:\n{lst}\n"
                                f"{f'Minutes left for everything: {mins_left}' if mins_left is not None else ''}\n"
                                f"She said: {heard}", 200)
        if j and j.get("intent"):
            intent, done_title, say = j["intent"], j.get("done_task"), (j.get("say") or "").strip()
        elif STUCK_RE.search(heard):
            intent = "stuck"
        elif BREAK_RE.search(heard):
            intent = "break"
        elif DONE_RE.search(heard) and not NOT_RE.search(heard):
            intent = "done"
        else:
            intent = "progress" if NOT_RE.search(heard) else "unclear"

    if intent == "other_task_done" and done_title:
        hit = next((t for t in todo if t["title"].lower() == str(done_title).lower()), None)
        if hit and hit is not cur:
            out["done_task"] = hit["id"]
            rest = [t for t in todo if t is not hit]
            out.update(intent=intent, say=f"Nice, {nn(hit)} is checked off! Now back to {nn(cur)}.",
                       all_done=not rest, next_checkin_sec=checkin_interval(due_dt, now, len(rest), 0))
            return out
        intent = "done" if hit is cur else "unclear"

    if intent == "done":
        rest = [t for t in todo if t is not cur]
        out.update(intent="done", advance=True, done_task=cur["id"])
        if not rest:
            out.update(all_done=True, say="That's everything! You did it. Awesome work tonight.")
        else:
            nxt = rest[0]
            out.update(next=nxt["id"], say=f"Awesome, {nn(cur)} is done! Next up: {nn(nxt)}.",
                       next_checkin_sec=checkin_interval(due_dt, now, len(rest), 0))
        return out

    defaults = {"progress": f"Okay, keep going on {nn(cur)}. I'll check back in a little bit.",
                "stuck": f"That's okay. Let's do one small part of {nn(cur)} first.",
                "break": "Okay, take a short break. I'll call you back in 3 minutes.",
                "off_topic": f"That sounds cool! Let's get back to {nn(cur)} now.",
                "unclear": f"I didn't quite get that. Are you done with {nn(cur)}? You can say done or not yet."}
    intent = intent if intent in defaults else "unclear"
    if intent in ("progress", "break", "unclear"):
        say = ""
    out.update(intent=intent, say=say or defaults[intent],
               next_checkin_sec=180 if intent == "break" else
               90 if intent in ("stuck", "unclear") else checkin_interval(due_dt, now, len(todo), 0))
    return out


# ------------------------------------------------------------------ TTS server (resident Orpheus on 127.0.0.1:7871)

TTS_DIR = Path(DATA_DIR) / "tts"
TTS_DIR.mkdir(parents=True, exist_ok=True)

_TTS_QUEUE: queue.Queue = queue.Queue()
_TTS_URGENT: queue.Queue = queue.Queue()  # lines the tablet is waiting on right now jump the batch
_TTS_WORKER_STARTED = False  # fix 1: put back
_TTS_START_LOCK = threading.Lock()  # fix 1: put back
_TTS_PENDING: set[str] = set()
_TTS_PENDING_LOCK = threading.Lock()
_TTS_SERVER_PID: int | None = None
_TTS_SERVER_LOCK = threading.Lock()

_SERVER_PY = str(Path(__file__).resolve().parent / "focus_tts_server.py")
_TTS_SERVER_URL = "http://127.0.0.1:7871"


def _tts_sha(text: str, voice: str = "") -> str:
    """Cache name of a line: sha1(text) for the default voice (Alex's, unchanged), sha1(voice|text) for a friend's voice."""
    return hashlib.sha1((f"{voice}|{text}" if voice else text).encode()).hexdigest()


def _cur_voice() -> str:
    """The voice of the current request's profile ('' = the default voice)."""
    try:
        from .focus_buddy import profile_voice
        return profile_voice()
    except Exception:
        return ""


def _ensure_server() -> None:
    """Ensure the resident TTS server is running. Call before first render or after connection error."""
    global _TTS_SERVER_PID
    with _TTS_SERVER_LOCK:
        # Always check first: a server started before a Master restart is still running and must be reused
        try:
            import urllib.request
            urllib.request.urlopen(f"{_TTS_SERVER_URL}/health", timeout=2)
            return  # server is alive
        except Exception:
            _TTS_SERVER_PID = None  # dead, restart below

        server_log = TTS_DIR / "server.log"
        proc = subprocess.Popen(
            [r"(local path)", _SERVER_PY],
            cwd=str(TTS_DIR),
            creationflags=0x08000000 | 0x00000200,
            stdout=open(server_log, "a", encoding="utf-8"),
            stderr=subprocess.STDOUT,
        )
        _TTS_SERVER_PID = proc.pid
        # Poll /health for up to 90 s
        for _ in range(180):  # 90 s at 0.5 s intervals
            time.sleep(0.5)
            try:
                import urllib.request
                resp = urllib.request.urlopen(f"{_TTS_SERVER_URL}/health", timeout=2)
                if resp.status == 200:
                    return
            except Exception:
                pass
        # If we get here, server didn't start in time – leave PID so caller can retry
        print("TTS server did not start within 90 s", flush=True)


def _render_via_server(text: str, path: str, voice: str = "") -> dict:
    """POST to the resident TTS server and return the response dict."""
    _ensure_server()
    import urllib.request
    body = json.dumps({"text": text, "path": path, **({"voice": voice} if voice else {})}).encode()
    req = urllib.request.Request(f"{_TTS_SERVER_URL}/render", data=body,
                                 headers={"Content-Type": "application/json"})
    resp = urllib.request.urlopen(req, timeout=180)
    return json.loads(resp.read())


def prefetch(lines: list[str], urgent: bool = False, voice: str | None = None) -> int:
    """Put lines onto the TTS queue (skips >300 chars, cached, or already pending). urgent=True puts them
    ahead of every batch line, even a line already waiting in the batch. voice None = the current request's
    profile voice. Returns count queued."""
    if voice is None:
        voice = _cur_voice()
    queued = 0
    for line in lines:
        if not line or not line.strip():
            continue
        if len(line) > 300:
            continue
        sha = _tts_sha(line, voice)
        cache = TTS_DIR / f"{sha}.wav"
        if cache.exists():
            continue
        with _TTS_PENDING_LOCK:
            if sha in _TTS_PENDING and not urgent:
                continue
            _TTS_PENDING.add(sha)
        (_TTS_URGENT if urgent else _TTS_QUEUE).put_nowait((line, voice))
        queued += 1
    _ensure_worker()
    return queued


def _ensure_worker() -> None:
    global _TTS_WORKER_STARTED
    if _TTS_WORKER_STARTED:
        return
    with _TTS_START_LOCK:
        if _TTS_WORKER_STARTED:
            return
        _TTS_WORKER_STARTED = True
        t = threading.Thread(target=_tts_worker, daemon=True, name="tts-worker")
        t.start()


def _tts_worker() -> None:
    """Render queued lines one at a time by POSTing to the resident TTS server. Urgent lines always go first."""
    while True:
        try:
            try:
                line, voice = _TTS_URGENT.get_nowait()
            except queue.Empty:
                line, voice = _TTS_QUEUE.get(timeout=0.25)
            sha = _tts_sha(line, voice)
            cache_path = str(TTS_DIR / f"{sha}.wav")
            if Path(cache_path).exists():
                continue
            try:
                result = _render_via_server(line, cache_path, voice)
                if not result.get("ok"):
                    print(f"TTS render failed: {result.get('error')}", flush=True)
            except Exception as e:
                print(f"TTS server error: {e}", flush=True)
                _ensure_server()  # try to restart
            finally:
                with _TTS_PENDING_LOCK:
                    _TTS_PENDING.discard(sha)
        except queue.Empty:
            continue
        except Exception as e:
            print(f"TTS worker error: {e}", flush=True)
            time.sleep(1)


# Warm lines for pre-rendering after Master start
_WARM_LINES_DEFAULT = [
    "Hi Alex! What are we working on today?",
    "Got it. What time does it all need to be done by?",
    "I didn't catch the jobs. What do you need to get done?",
    "What do you need to get done tonight?",
    "I can't reach the computer, let's type it together.",
    "I can't hear you yet. Let's type it together.",
    "Thank you for telling me. I'm letting your mom or dad know right now. You're not in trouble.",
    "Thank you for telling me. I'm getting your mom or dad right now. You're not in trouble.",
    "Everything is done! Awesome work tonight.",
    "That's everything! You did it. Awesome work tonight.",
]


def warm_lines(name: str = "Alex") -> list[str]:
    """Return the warm-up TTS lines for the given name."""
    return [l.replace("Alex", name, 1) for l in _WARM_LINES_DEFAULT]


def routine_lines(pid: str = "") -> list[str]:
    """The first question for every saved routine of one profile ('' = Alex), so it is ready at once
    (owner 2026-12-10 06:33)."""
    try:
        from .focus_buddy import load_library, _PROFILE
        tok = _PROFILE.set(pid)
        try:
            return [f"Okay, {r['name']}! What time does it need to be done by?" for r in load_library().get("routines", [])]
        finally:
            _PROFILE.reset(tok)
    except Exception:
        return []


def _warm_all() -> None:
    """Alex's warm lines and routine questions in the default voice, then each friend's with their own name and voice
    (owner 2026-12-10 12:55)."""
    prefetch(warm_lines("Alex") + routine_lines(""), voice="")
    from .focus_buddy import _profiles, profile_voice
    for pid, p in _profiles().items():
        name = " ".join(str(p.get("name") or "").split())[:40] or "friend"
        prefetch(warm_lines(name) + routine_lines(pid), voice=profile_voice(pid))


# Background warm-up thread (renders warm lines once after 90 s, then every 10 min)
def _warmup_thread():
    time.sleep(90)
    while True:
        try:
            _warm_all()
        except Exception:
            pass
        time.sleep(600)


threading.Thread(target=_warmup_thread, daemon=True, name="tts-warmup").start()



# ------------------------------------------------------------------ Router

router = APIRouter()


@router.post("/focus/plan")
async def focus_plan(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied

    content_type = request.headers.get("content-type", "")

    if "multipart/form-data" in content_type:
        form = await request.form()
        audio_file = form.get("audio")
        now = form.get("now")
        due = form.get("due")
        in_minutes = form.get("in_minutes")
        tasks_raw = form.get("tasks")

        text = ""
        if audio_file is not None and hasattr(audio_file, "read"):
            tmpdir = tempfile.mkdtemp()
            try:
                audio_path = os.path.join(tmpdir, "plan.webm")
                content = await audio_file.read()
                with open(audio_path, "wb") as f:
                    f.write(content)
                text = await run_in_threadpool(transcribe, audio_path)
            finally:
                import shutil
                shutil.rmtree(tmpdir, ignore_errors=True)

        body: dict = {"text": text}
        if now:
            body["now"] = now
        if due:
            body["due"] = due
        if in_minutes:
            body["in_minutes"] = in_minutes
        if tasks_raw:
            try:
                body["tasks"] = json.loads(tasks_raw)
            except (json.JSONDecodeError, TypeError):
                body["tasks"] = []

        result = await run_in_threadpool(do_plan, body)
        lines: list[str] = []
        if result.get("need") is None and result.get("tasks"):
            lines.append(result["say"])
            for n in range(3):
                for t in result["tasks"]:
                    lines.append(ask_line(t.get("noun") or t.get("title", "").lower(), n))
        prefetch(lines)
        log_event("server", "plan", {"heard": text, "tasks": [t.get("title") for t in (result.get("tasks") or [])], "due": result.get("due"), "in_minutes": result.get("in_minutes"), "need": result.get("need"), "say": result.get("say")})
        return {**result, "heard": text}

    # JSON body
    body = await request.json()
    result = await run_in_threadpool(do_plan, body)
    lines: list[str] = []
    if result.get("need") is None and result.get("tasks"):
        lines.append(result["say"])
        for n in range(3):
            for t in result["tasks"]:
                lines.append(ask_line(t.get("noun") or t.get("title", "").lower(), n))
    prefetch(lines)
    log_event("server", "plan", {"heard": (body.get("text") or ""), "tasks": [t.get("title") for t in (result.get("tasks") or [])], "due": result.get("due"), "in_minutes": result.get("in_minutes"), "need": result.get("need"), "say": result.get("say")})
    return {**result, "heard": (body.get("text") or "")}


@router.post("/focus/talk")
async def focus_talk(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied

    body = await request.json()
    result = await run_in_threadpool(do_checkin, body)

    name = body.get("name", "")
    heard = (body.get("heard") or "").strip()

    if result.get("intent") == "distress":
        add_alert("distress", message=f'{name} said: "{heard}"', child=name)
    elif result.get("alert_parent"):
        add_alert("ignored", child=name)

    if not heard:
        prefetch([result.get("say", "")] if result.get("say") else [])

    log_event("server", "talk", {"heard": heard, "intent": result.get("intent"), "say": result.get("say"), "done_task": result.get("done_task")})
    return result


_FFMPEG = os.environ.get("FOCUS_FFMPEG", "ffmpeg")  # cloud build


def _mp3_for(wav: Path) -> Path | None:
    """Small mono 48 kbps mp3 copy of a cached wav (made once, kept next to it)."""
    mp3 = wav.with_suffix(".mp3")
    if mp3.exists():
        return mp3
    tmp = wav.with_suffix(".tmp.mp3")
    try:
        subprocess.run([_FFMPEG, "-y", "-loglevel", "error", "-i", str(wav), "-ac", "1", "-c:a", "libmp3lame", "-b:a", "48k", str(tmp)],
                       timeout=30, check=True)
        os.replace(tmp, mp3)
        return mp3
    except Exception as e:
        print(f"TTS mp3 failed: {e}", flush=True)
        return None


@router.get("/focus/tts")
async def focus_tts(request: Request, text: str = "", format: str = "", prio: str = ""):
    denied = _auth(request)
    if denied is not None:
        return denied
    if not text:
        return JSONResponse({"error": "text required"}, status_code=400)
    voice = _cur_voice()
    sha = _tts_sha(text, voice)
    cache = TTS_DIR / f"{sha}.wav"

    def _serve():
        if cache.exists():
            if format == "mp3b64":
                mp3 = _mp3_for(cache)
                if mp3 is not None:
                    return JSONResponse({"audio": base64.b64encode(mp3.read_bytes()).decode("ascii"), "mime": "audio/mpeg"})
            if format in ("b64", "mp3b64"):
                return JSONResponse({"audio": base64.b64encode(cache.read_bytes()).decode("ascii"), "mime": "audio/wav"})
            return FileResponse(str(cache), media_type="audio/wav")
        return None

    if (r := _serve()) is not None:
        return r
    prefetch([text], urgent=(prio != "low"), voice=voice)
    # Wait up to 20 s for the cache file to appear
    for _ in range(80):  # 20 s at 0.25 s intervals
        await asyncio.sleep(0.25)
        if (r := _serve()) is not None:
            return r
    return JSONResponse({"pending": True}, status_code=202)


@router.post("/focus/tts/prefetch")
async def focus_tts_prefetch(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    body = await request.json()
    lines = body.get("lines", [])
    prefetch(lines)
    return {"queued": len(lines)}
