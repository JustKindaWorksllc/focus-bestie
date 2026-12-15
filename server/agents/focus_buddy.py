"""Focus Buddy API. Mounted from agents/orgapi.py."""
import os
import json
import threading
import time
import datetime
import tempfile
import subprocess
import shutil
import contextvars
import hashlib
import hmac
import re
from fastapi import APIRouter, Request, File, Form, UploadFile
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

DATA_DIR = os.environ.get('FOCUS_DATA_DIR', '/srv/focus/data/focus_buddy')  # cloud build
STATE_FILE = os.path.join(DATA_DIR, 'state.json')
os.makedirs(DATA_DIR, exist_ok=True)

_lock = threading.Lock()

# Profiles (owner 2026-12-10: a friend tries the app on an iPhone). Each friend has their own key and data folder
# data/focus_buddy/profiles/<id>/. profiles.json: {"profiles": {"<id>": {"name": "<their name>", "key_sha256": "<hex>"}}}
# - only key hashes are stored. A request without a profile key is Alex's, exactly as before (data stays in DATA_DIR).
PROFILES_FILE = os.path.join(DATA_DIR, 'profiles.json')
WEB_DIR = os.path.join(DATA_DIR, 'web')
_PROFILE = contextvars.ContextVar("focus_profile", default="")
_PID_RE = re.compile(r"[a-z0-9_-]{1,32}")
# Requests for the friends' host name may use a friend key only - never Alex's.
FRIEND_HOST = os.environ.get("FOCUS_FRIEND_HOST", "").lower()  # optional host name that only takes family keys


def _profiles():
    try:
        with open(PROFILES_FILE, 'r', encoding='utf-8') as f:
            p = json.load(f).get("profiles") or {}
        return {k: v for k, v in p.items() if _PID_RE.fullmatch(str(k)) and isinstance(v, dict)} if isinstance(p, dict) else {}
    except Exception:
        return {}


def _key_match(key):
    """(profile id, is_parent_key) for a friend's child key or parent key, or ('', False)."""
    key = (key or "").strip()
    if len(key) < 16:
        return "", False
    h = hashlib.sha256(key.encode()).hexdigest()
    today = datetime.date.today().isoformat()
    for pid, p in _profiles().items():
        if p.get("revoked") or (p.get("expires") and str(p.get("expires")) < today):
            continue  # a beta family whose year is over, or whose beta key was revoked (owner 2026-12-13 19:43)
        if hmac.compare_digest(str(p.get("key_sha256") or ""), h):
            return pid, False
        if p.get("parent_key_sha256") and hmac.compare_digest(str(p.get("parent_key_sha256")), h):
            return pid, True
    return "", False


def _profile_for_key(key):
    """Return the profile id whose child key or parent key matches, or ''."""
    return _key_match(key)[0]


# A friend's child key may not do what only the parent page does (Grok/owner 2026-12-10 12:59): start/stop sessions,
# change saved tasks and routines, switch the event log. Those need the friend's parent key.
_PARENT_ONLY = ("/focus/control", "/focus/library", "/focus/eventlog")


VOICES = ("tara", "leah", "jess", "leo", "dan", "mia", "zac", "zoe")


def profile_voice(pid=None):
    """The voice of a friend profile (profiles.json "voice"), or '' for the default voice (Alex's).
    pid None = the current request's profile."""
    pid = _PROFILE.get() if pid is None else pid
    v = str((_profiles().get(pid) or {}).get("voice") or "") if pid else ""
    return v if v in VOICES else ""


def _pdir():
    """Data folder of the current request's profile (DATA_DIR for Alex)."""
    pid = _PROFILE.get()
    if not pid or not _PID_RE.fullmatch(pid):
        return DATA_DIR
    if (_profiles().get(pid) or {}).get("main"):
        return DATA_DIR  # "main": true = another device of Alex's, e.g. her iPad web link (owner 2026-12-10 19:10)
    d = os.path.join(DATA_DIR, 'profiles', pid)
    os.makedirs(d, exist_ok=True)
    return d

# owner 2026-12-10 14:34 "we should prioritize those requests": a child's voice request holds other GPU work between
# steps for a few minutes (agents/docs_priority.py focus lane), so new buddy lines render fast.
_VOICE_PATHS = ("/focus/plan", "/focus/talk", "/focus/checkin", "/focus/tts", "/focus/tts/warm", "/focus/tts/prefetch")


def _voice_touch(request):
    try:
        path = request.url.path.rstrip("/")
        if path.endswith(_VOICE_PATHS):
            from . import docs_priority
            docs_priority.focus_touch(path.rsplit("/focus/", 1)[-1])
    except Exception:
        pass


# _auth is copied from agents/household_sync.py (see draft at (local path))
def _auth(request: Request):
    from . import app_downloads as ad

    pid, parent = _key_match(request.headers.get("x-jkw-app-key"))
    _PROFILE.set(pid)
    if pid:
        if request.method == "POST" and request.url.path.rstrip("/").endswith(_PARENT_ONLY) and not parent:
            return JSONResponse({"error": "This needs the parent page."}, status_code=403)
        _voice_touch(request)
        return None  # a friend's key: allowed, but only ever sees data/focus_buddy/profiles/<pid>
    if (request.headers.get("host") or "").split(":")[0].strip().lower() == FRIEND_HOST:
        return JSONResponse({"error": "Not authorized."}, status_code=401)

    auth = ad._alexa_authed(request)
    if auth == "locked":
        return ad._locked_resp()
    if not auth:
        if ad._from_cloudflare(request) or ad._grocery_sync_cfg().get("origin_app_key"):
            return JSONResponse({"error": "Focus Buddy isn't authorized."}, status_code=401)
        return ad._challenge()
    _voice_touch(request)
    return None

router = APIRouter()


def load_state():
    try:
        with open(os.path.join(_pdir(), 'state.json'), 'r', encoding='utf-8') as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {"session": {}, "alerts": [], "control": [], "next_alert_id": 1, "next_command_id": 1}


def save_state(state):
    pdir = _pdir()
    fd, tmp_path = tempfile.mkstemp(dir=pdir)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(state, f)
        os.replace(tmp_path, os.path.join(pdir, 'state.json'))
    except Exception:
        os.unlink(tmp_path)
        raise


def _make_alert(state, atype, message, label, child):
    """Append an alert dict to state['alerts'], bump next_alert_id, return the id."""
    if atype == 'out_of_time':
        label = label or 'Out of time'
        message = message or f"{child or 'Alex'} ran out of time"
    elif atype == 'distress':
        label = label or 'Needs you now'
        message = message or f"{child or 'Alex'} may be upset"
    elif atype == 'ignored':
        label = label or 'Not answering'
        message = message or f"{child or 'Alex'} isn't answering check-ins"
    elif atype == 'all_done':
        label = label or 'All done!'
        message = message or f"{child or 'Alex'} finished everything!"
    else:
        label = label or atype

    alert = {
        "id": state['next_alert_id'],
        "type": atype,
        "label": label,
        "message": message,
        "timestamp": datetime.datetime.now().isoformat(),
        "child": child
    }
    state['alerts'].append(alert)
    if len(state['alerts']) > 200:
        state['alerts'] = state['alerts'][-200:]
    state['next_alert_id'] += 1
    return alert['id']


def add_alert(atype, message="", label="", child=""):
    with _lock:
        state = load_state()
        aid = _make_alert(state, atype, message, label, child)
        if atype == 'out_of_time' and isinstance(state.get('session'), dict):
            state['session']['out_of_time_sent'] = True
        save_state(state)
        return aid


EVENTS_DIR = os.path.join(DATA_DIR, 'events')
_ev_lock = threading.Lock()


def eventlog_on():
    try:
        with open(os.path.join(_pdir(), 'eventlog.json'), 'r', encoding='utf-8') as f:
            return bool(json.load(f).get('on', True))
    except Exception:
        return True


def _roll_events(now, ev_dir=EVENTS_DIR):
    cutoff = (now - datetime.timedelta(days=10)).strftime('%Y-%m-%d')
    for name in os.listdir(ev_dir):
        if name.endswith('.jsonl') and name[:10] < cutoff:
            old = os.path.join(ev_dir, '_to_delete')
            os.makedirs(old, exist_ok=True)
            shutil.move(os.path.join(ev_dir, name), os.path.join(old, name))


def log_event(source, etype, data=None, at=None):
    """Append one interaction (text only) to events/YYYY-MM-DD.jsonl while the event log is on."""
    if not eventlog_on():
        return False
    now = datetime.datetime.now()
    rec = {"at": at or now.isoformat(timespec='seconds'), "logged": now.isoformat(timespec='seconds'),
           "source": source, "type": etype, "data": data or {}}
    try:
        ev_dir = os.path.join(_pdir(), 'events')
        with _ev_lock:
            os.makedirs(ev_dir, exist_ok=True)
            with open(os.path.join(ev_dir, now.strftime('%Y-%m-%d') + '.jsonl'), 'a', encoding='utf-8') as f:
                f.write(json.dumps(rec, ensure_ascii=False) + '\n')
            _roll_events(now, ev_dir)
    except Exception:
        return False
    return True


LIBRARY_PATH = os.path.join(DATA_DIR, 'library.json')


def _clean_names(items, limit):
    out = []
    for x in items if isinstance(items, list) else []:
        s = " ".join(str(x or "").split())[:40]
        if s and s.lower() not in [o.lower() for o in out]:
            out.append(s)
    return out[:limit]


def load_library():
    try:
        with open(os.path.join(_pdir(), 'library.json'), 'r', encoding='utf-8') as f:
            lib = json.load(f)
    except Exception:
        lib = {}
    routines = []
    for r in lib.get("routines") or []:
        if isinstance(r, dict) and " ".join(str(r.get("name") or "").split()):
            routines.append({"name": " ".join(str(r.get("name")).split())[:40], "tasks": _clean_names(r.get("tasks"), 20)})
    return {"tasks": _clean_names(lib.get("tasks"), 60), "routines": routines[:20]}


def all_libraries():
    """Alex's library plus every friend profile's (used by the voice warm-up)."""
    out = [load_library()]
    for pid in _profiles():
        tok = _PROFILE.set(pid)
        try:
            out.append(load_library())
        finally:
            _PROFILE.reset(tok)
    return out


def _check_out_of_time():
    """Check if the current session is out of time and append an alert if so.
    Takes _lock itself, loads state, decides, and saves once."""
    with _lock:
        state = load_state()
        if not state['session'].get('active') or 'due' not in state['session']:
            return
        due_str = state['session'].get('due') or ""
        if not due_str:
            return
        try:
            due_dt = datetime.datetime.fromisoformat(due_str.replace("Z", "+00:00"))
        except (ValueError, TypeError):
            return

        now = datetime.datetime.now(datetime.timezone.utc) if due_dt.tzinfo else datetime.datetime.now()

        if due_dt + datetime.timedelta(minutes=3) < now and not state['session'].get('out_of_time_sent'):
            tasks = state['session'].get('tasks', [])
            undone = [t for t in tasks if not t.get('done')]
            if undone:
                child = state['session'].get('child', 'Alex')
                _make_alert(state, 'out_of_time',
                            message=f"{child} ran out of time - {len(undone)} tasks left",
                            label='Out of time', child=child)
                state['session']['out_of_time_sent'] = True
                save_state(state)


# Resident Whisper worker (owner 2026-12-13 18:21: the wait after she stops talking felt long). Loading the model for
# every answer took ~2.5 s; the worker keeps it loaded (~0.5 s). Any problem -> the old one-shot command below.
_STT_PY = r"(local path)"
_STT_WORKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "focus_stt_worker.py")
_stt_lock = threading.Lock()
_stt = {"proc": None, "lines": None}


def _stt_stop():
    p = _stt["proc"]
    _stt["proc"] = None
    if p is not None:
        try:
            p.kill()
        except Exception:
            pass


def _stt_read(timeout):
    import queue
    try:
        return _stt["lines"].get(timeout=timeout)
    except queue.Empty:
        return None


def _stt_start():
    import queue
    p = subprocess.Popen([_STT_PY, "-u", _STT_WORKER], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    lines = queue.Queue()

    def _pump():
        for line in p.stdout:
            lines.put(line)
        lines.put(None)
    threading.Thread(target=_pump, daemon=True).start()
    _stt["proc"], _stt["lines"] = p, lines
    first = _stt_read(120)
    if not first or '"ready"' not in first:
        _stt_stop()
        raise RuntimeError("stt worker did not start")


def _transcribe_resident(path):
    with _stt_lock:
        if _stt["proc"] is None or _stt["proc"].poll() is not None:
            _stt_start()
        try:
            _stt["proc"].stdin.write(os.path.abspath(path) + "\n")
            _stt["proc"].stdin.flush()
            line = _stt_read(60)
            j = json.loads(line) if line else None
        except Exception:
            j = None
        if not j:
            _stt_stop()
            raise RuntimeError("stt worker failed")
        if "text" not in j:
            raise RuntimeError("stt worker: " + str(j.get("error")))
        return j["text"]


def _stt_warm():
    try:
        with _stt_lock:
            if _stt["proc"] is None:
                _stt_start()
    except Exception:
        pass


pass  # cloud build: speech to text goes to DeepInfra (agents/focus_cloud.py)


def transcribe(path):
    """Transcribe a WebM audio file using Whisper. Returns stripped text or '' on error."""
    try:
        return _transcribe_resident(path)
    except Exception:
        pass
    tmpdir = tempfile.mkdtemp()
    try:
        subprocess.run(
            [r"(local path)", "-m", "whisper", path,
             "--model", "base", "--language", "en", "--output_format", "txt",
             "--output_dir", tmpdir, "--fp16", "False"],
            cwd=tmpdir, timeout=120, check=True, capture_output=True
        )
        txt_path = os.path.join(tmpdir, os.path.splitext(os.path.basename(path))[0] + '.txt')
        with open(txt_path, 'r', encoding='utf-8') as f:
            return f.read().strip()
    except Exception:
        return ""
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _distress_check(text, child):
    """Check for distress phrases and add an alert if found. Returns True if distress detected."""
    distress_phrases = ["hate myself", "kill myself", "want to die", "hurt myself",
                        "i'm scared", "im scared", "someone hurt me", "help me"]
    text_lower = text.lower()
    if any(phrase in text_lower for phrase in distress_phrases):
        add_alert('distress', message=f'{child} said: "{text}" - Focus Buddy is not an emergency service; if anyone is in danger, call 911.', child=child)
        return True
    return False


# ---- Endpoints ----

def _clean_reminders(items):
    out = []
    for r in items if isinstance(items, list) else []:
        if isinstance(r, dict) and isinstance(r.get('at'), (int, float)):
            out.append({"at": int(r['at']), "kind": str(r.get('kind') or "nudge")[:10], "task": str(r.get('task') or "")[:60], "text": str(r.get('text') or "")[:120]})
    return out[:30]


@router.post("/focus/state")
async def set_state(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    body = await request.json()
    with _lock:
        state = load_state()
        prev_active = state['session'].get('active')
        prev_due = state['session'].get('due')
        is_same_session = prev_active and prev_due == body.get('due')
        prev_sent = state['session'].get('out_of_time_sent', False)
        # a tablet with no session that did not run this one (new tablet, app reinstalled) must not wipe it (e2e 2026-12-14)
        if prev_active and not body.get('active') and body.get('startedAt') != state['session'].get('startedAt'):
            return {"ok": True, "kept": True}
        # Replace session with new fields; keep out_of_time_sent only for same session
        state['session'] = {
            "active": body.get('active'),
            "startedAt": body.get('startedAt'),
            "child": body.get('child') or "Alex",
            "tasks": body.get('tasks'),
            "currentTask": body.get('currentTask'),
            "due": body.get('due'),
            "timeRemaining": body.get('timeRemaining'),
            "lastSaid": body.get('lastSaid'),
            "reminders": _clean_reminders(body.get('reminders')),
            "debug": body.get('debug'),
        }
        state['session']['out_of_time_sent'] = prev_sent if is_same_session else False
        save_state(state)
        return {"ok": True}


@router.get("/focus/state")
async def get_state(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    with _lock:
        state = load_state()
        session = state['session'].copy()
        session.pop('out_of_time_sent', None)

        if not session.get('active'):
            return {"active": False, "debug": session.get('debug')}

        if 'due' in session and session['due']:
            due_str = session['due']
            try:
                due_dt = datetime.datetime.fromisoformat(due_str.replace("Z", "+00:00"))
            except ValueError:
                try:
                    due_dt = datetime.datetime.fromisoformat(due_str)
                except ValueError:
                    # Cannot parse — leave timeRemaining as stored
                    return session

            now = datetime.datetime.now(datetime.timezone.utc) if due_dt.tzinfo else datetime.datetime.now()
            diff = (due_dt - now).total_seconds()
            session['timeRemaining'] = max(0, int(diff))

        return session


@router.get("/focus/alerts")
async def get_alerts(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    since = int(request.query_params.get('since', 0))
    with _lock:
        state = load_state()
        alerts = [a for a in state['alerts'] if a['id'] > since]
        alerts.sort(key=lambda x: x['id'])
        return {"alerts": alerts}


@router.post("/focus/events")
async def focus_events(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "error": "bad json"}, status_code=400)
    events = body.get("events") if isinstance(body, dict) else None
    if not isinstance(events, list):
        return JSONResponse({"ok": False, "error": "events must be a list"}, status_code=400)
    on = eventlog_on()
    n = 0
    if on:
        for e in events[:500]:
            if isinstance(e, dict):
                data = {k: v for k, v in e.items() if k not in ("type", "at")}
                if log_event("tablet", str(e.get("type") or "event")[:40], data, at=(str(e.get("at") or "")[:32] or None)):
                    n += 1
    return {"ok": True, "on": on, "logged": n}


@router.get("/focus/eventlog")
async def focus_eventlog_get(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    return {"on": eventlog_on()}


@router.post("/focus/eventlog")
async def focus_eventlog_set(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    try:
        body = await request.json()
    except Exception:
        body = {}
    on = bool(body.get("on", True)) if isinstance(body, dict) else True
    with open(os.path.join(_pdir(), 'eventlog.json'), 'w', encoding='utf-8') as f:
        json.dump({"on": on}, f)
    return {"ok": True, "on": on}


@router.post("/focus/alerts")
async def post_alert(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    body = await request.json()
    atype = body.get("type") or "alert"
    message = body.get("message") or ""
    label = body.get("label") or ""
    child = body.get("child_name") or body.get("child") or "Alex"
    new_id = add_alert(atype, message=message, label=label, child=child)
    return {"ok": True, "id": new_id}


@router.get("/focus/library")
async def get_library(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    return load_library()


@router.post("/focus/library")
async def post_library(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "bad json"}, status_code=400)
    if not isinstance(body, dict):
        return JSONResponse({"error": "bad json"}, status_code=400)
    with _lock:
        lib = load_library()
        if "tasks" in body:
            lib["tasks"] = _clean_names(body.get("tasks"), 60)
        if "routines" in body:
            routines = []
            for r in body.get("routines") if isinstance(body.get("routines"), list) else []:
                if isinstance(r, dict) and " ".join(str(r.get("name") or "").split()):
                    routines.append({"name": " ".join(str(r.get("name")).split())[:40], "tasks": _clean_names(r.get("tasks"), 20)})
            lib["routines"] = routines[:20]
        with open(os.path.join(_pdir(), 'library.json'), 'w', encoding='utf-8') as f:
            json.dump(lib, f, ensure_ascii=False, indent=1)
    log_event("server", "library_saved", {"tasks": len(lib["tasks"]), "routines": [r["name"] for r in lib["routines"]]})
    return {"ok": True, **lib}


@router.post("/focus/control")
async def post_control(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    body = await request.json()
    action = body.get('action')
    valid_actions = ('add_time', 'add_task', 'remind_now', 'remind_at', 'end_session', 'start_session', 'move_reminder')
    if action not in valid_actions:
        return JSONResponse({"error": "unknown action"}, status_code=400)
    if action == 'start_session' and not _clean_names(body.get('tasks'), 20):
        return JSONResponse({"error": "start_session needs tasks"}, status_code=400)
    if action == 'move_reminder' and not (isinstance(body.get('from'), (int, float)) and isinstance(body.get('to'), (int, float))):
        return JSONResponse({"error": "move_reminder needs from and to"}, status_code=400)
    with _lock:
        state = load_state()
        cmd_id = state['next_command_id']
        cmd = {
            "id": cmd_id,
            "action": action,
            "minutes": body.get('minutes'),
            "name": body.get('name'),
            "words": body.get('words'),
            "time": body.get('time'),
            "from": body.get('from') if action == 'move_reminder' else None,
            "to": body.get('to') if action == 'move_reminder' else None,
            "tasks": _clean_names(body.get('tasks'), 20) if action == 'start_session' else None,
            "due": body.get('due') if action == 'start_session' else None,
            "routine": body.get('routine') if action == 'start_session' else None,
            "at": datetime.datetime.now().isoformat()
        }
        state['control'].append(cmd)
        state['next_command_id'] += 1
        if action == 'end_session':
            state['session']['active'] = False  # the parent's End works even when no tablet is open (e2e 2026-12-14)
        if len(state['control']) > 100:
            state['control'] = state['control'][-100:]
        save_state(state)

        if action == 'add_time':
            msg = f"Added {cmd['minutes']} minutes"
        elif action == 'add_task':
            msg = f"Added task: {cmd['name']}"
        elif action == 'remind_now':
            msg = "Reminder sent"
        elif action == 'remind_at':
            msg = f"Reminder set for {cmd['time']}"
        elif action == 'move_reminder':
            msg = "Reminder moved"
        elif action == 'end_session':
            msg = "Session ended"
        elif action == 'start_session':
            msg = f"Session started: {len(cmd['tasks'])} tasks" + (f" by {cmd['due']}" if cmd['due'] else "")
        else:
            msg = "Unknown action"

        return {"ok": True, "id": cmd_id, "message": msg}


@router.get("/focus/control")
async def get_control(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    since = int(request.query_params.get('since', 0))
    with _lock:
        state = load_state()
        cmds = [c for c in state['control'] if c['id'] > since]
        cmds.sort(key=lambda x: x['id'])
        return {"commands": cmds}


_WEB_TYPES = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
              ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
              ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
              ".mp3": "audio/mpeg", ".wav": "audio/wav"}


@router.get("/focus/web/{token}")
async def focus_web_root(token: str):
    from fastapi.responses import RedirectResponse
    if not _profile_for_key(token):
        return JSONResponse({"error": "not found"}, status_code=404)
    return RedirectResponse(f"/api/focus/web/{token}/", status_code=302)


@router.get("/focus/web/{token}/{name:path}")
async def focus_web(token: str, name: str = ""):
    """The iPhone web version (Safari > Add to Home Screen) from WEB_DIR. Works only with a friend's key in the link."""
    from fastapi.responses import Response
    pid, parent = _key_match(token)
    if not pid:
        return JSONResponse({"error": "not found"}, status_code=404)
    if name.split("/")[0] == "parent" and not parent:
        return JSONResponse({"error": "not found"}, status_code=404)  # the parent page only opens with the parent key
    if name.split("/")[-1] == "profile.js":
        p = _profiles().get(pid) or {}
        js = "window.FOCUS_WEB = " + json.dumps({"profile": pid, "name": str(p.get("name") or "")[:40],
                                                 "buddy": str(p.get("buddy") or "")[:20],
                                                 "beta_until": str(p.get("expires") or "")[:10]}) + ";\n"
        return Response(js, media_type="application/javascript", headers={"Cache-Control": "no-store"})
    if not name or name.endswith("/"):
        name = name + "index.html"  # parent/ -> parent/index.html (the parent page for a friend, 2026-12-10)
    root = os.path.realpath(WEB_DIR)
    path = os.path.realpath(os.path.join(root, name or "index.html"))
    own = os.path.realpath(os.path.join(DATA_DIR, 'profiles', pid, 'web'))  # a friend's own files (their buddy's pictures) win
    own_path = os.path.realpath(os.path.join(own, name or "index.html"))
    if own_path.startswith(own + os.sep) and os.path.isfile(own_path):
        root, path = own, own_path
    ext = os.path.splitext(path)[1].lower()
    if not path.startswith(root + os.sep) or not os.path.isfile(path) or ext not in _WEB_TYPES:
        return JSONResponse({"error": "not found"}, status_code=404)
    with open(path, 'rb') as f:
        data = f.read()
    return Response(data, media_type=_WEB_TYPES[ext], headers={"Cache-Control": "no-cache"})


@router.post("/focus/checkin")
async def checkin(request: Request, audio: UploadFile = File(...), question: str = Form("")):
    denied = _auth(request)
    if denied is not None:
        return denied
    _check_out_of_time()
    tmpdir = tempfile.mkdtemp()
    try:
        audio_path = os.path.join(tmpdir, 'answer.webm')
        content = await audio.read()
        with open(audio_path, 'wb') as f:
            f.write(content)

        text = await run_in_threadpool(transcribe, audio_path)

        log_event("server", "checkin_heard", {"text": text})

        child = "Alex"
        with _lock:
            state = load_state()
            if 'session' in state and 'child' in state['session']:
                child = state['session']['child']

        distress = _distress_check(text, child)

        return {"transcription": text, "distress_detected": distress}
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

try:  # Focus Buddy public beta: keys, sign-up page, avatars, request form, admin page (owner 2026-12-13 19:43)
    from . import focus_beta  # noqa: F401,E402  (adds its routes to this router)
except Exception as _e:
    print(f"focus beta routes not loaded: {_e}", flush=True)
