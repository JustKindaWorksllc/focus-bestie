"""Focus Bestie parent feedback + the team's Focus Bestie dashboard (owner 2026-12-13 20:43).

- POST /api/focus/feedback (parent page, parent key): saves the parent's feedback as a ticket in
  data/focus_buddy/feedback.json and posts a short notice in the Focus Bestie Team Room thread. The notice never carries
  the parent's words: outside text is not posted into the Team Room (the Team Room refuses public intake text), so the
  team reads it on the dashboard.
- GET /api/focus/hq: dashboard data for /hq/focus.html - families and their use, beta keys and requests, feedback
  tickets, sales. Only on the PC / Tailscale: refused through Cloudflare and on the friends' host name.
- POST /api/focus/hq/ticket: mark a ticket done or open again.

The routes are added to agents/focus_buddy.py's router (imported at the end of agents/focus_beta.py).
"""
import datetime
import json
import os
import re
import threading
import time

from fastapi import Request
from fastapi.responses import JSONResponse

from .focus_buddy import DATA_DIR, FRIEND_HOST, _PROFILE, _auth, _key_match, _profiles, router

FEEDBACK_FILE = os.path.join(DATA_DIR, "feedback.json")
BETA_FILE = os.path.join(DATA_DIR, "beta.json")
THREAD = "focus-bestie"   # where the team notices go (agents/teamroom.py stand-in queues them)
HQ_PAGE = "/hq/focus.html"
COUNTED = ("app_open", "session_start", "session_all_done", "task_done", "checkin_heard", "talk")
_lock = threading.Lock()
_hits = {}


def _load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _save(path, d):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=1)
    os.replace(tmp, path)


def _now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def _local_only(request):
    """None when the call comes from the PC or Tailscale; a 404 through Cloudflare or on the friends' host name."""
    h = request.headers
    if h.get("cf-ray") or h.get("cf-connecting-ip") or (h.get("host") or "").split(":")[0].lower() == FRIEND_HOST:
        return JSONResponse({"error": "not found"}, status_code=404)
    return None


def _family_label(pid, email=True):
    """Never a child's name (owner 2026-12-13 21:08): the parent's email or a family number (agents/focus_beta.py)."""
    from .focus_beta import family_label
    return family_label(pid, email)


def _notice(text):
    try:
        from . import teamroom
        teamroom.add_message(THREAD, "focusbestie", text, source="focus-feedback", watch=False)
    except Exception as e:
        print("focus feedback notice not posted:", e, flush=True)


@router.post("/focus/feedback")
async def feedback(request: Request):
    denied = _auth(request)
    if denied is not None:
        return denied
    pid, parent = _key_match(request.headers.get("x-jkw-app-key"))
    if pid and not parent:
        return JSONResponse({"error": "This needs the parent page."}, status_code=403)
    try:
        b = await request.json()
    except Exception:
        b = None
    text = str((b or {}).get("text") or "").replace("\r\n", "\n").strip()[:2000] if isinstance(b, dict) else ""
    if len(text) < 3:
        return JSONResponse({"error": "Please write a little about what you'd like us to know."}, status_code=400)
    who = pid or "home"
    now = time.time()
    hits = [t for t in _hits.get(who, []) if now - t < 3600]
    if len(hits) >= 5:
        return JSONResponse({"error": "Thanks! You've sent a lot today - please try again in an hour."}, status_code=429)
    _hits[who] = hits + [now]
    with _lock:
        d = _load(FEEDBACK_FILE, {})
        d = d if isinstance(d, dict) else {}
        n = int(d.get("next") or 1)
        item = {"id": "F" + str(n), "at": _now(), "profile": who, "text": text, "status": "open"}
        d["next"] = n + 1
        d.setdefault("items", []).append(item)
        _save(FEEDBACK_FILE, d)
    label = _family_label(who, email=False)  # the Team Room notice gets a family number, not an email
    threading.Thread(target=_notice, daemon=True, args=(
        "New parent feedback " + item["id"] + " from " + label + ". Read it on the Focus Bestie dashboard: " + HQ_PAGE,)).start()
    return {"ok": True, "id": item["id"]}


def _event_dir(pid, p):
    if pid == "home" or p.get("main"):
        return os.path.join(DATA_DIR, "events")
    return os.path.join(DATA_DIR, "profiles", pid, "events")


def _usage(folder, days=60):
    """Counts of the main events for the last 7 days and the last `days` days, plus the last time anything happened."""
    week = (datetime.date.today() - datetime.timedelta(days=6)).isoformat()
    first = (datetime.date.today() - datetime.timedelta(days=days - 1)).isoformat()
    out = {"week": {k: 0 for k in COUNTED}, "all": {k: 0 for k in COUNTED}, "last": "", "active_days": 0}
    try:
        names = sorted(n for n in os.listdir(folder) if re.fullmatch(r"\d{4}-\d{2}-\d{2}\.jsonl", n) and n[:10] >= first)
    except Exception:
        return out
    for n in names:
        day = n[:10]
        seen = False
        try:
            with open(os.path.join(folder, n), encoding="utf-8") as f:
                for line in f:
                    try:
                        e = json.loads(line)
                    except Exception:
                        continue
                    t = e.get("type")
                    when = str(e.get("logged") or e.get("at") or "")
                    if when > out["last"]:
                        out["last"] = when
                    seen = True
                    if t in COUNTED:
                        out["all"][t] += 1
                        if day >= week:
                            out["week"][t] += 1
        except Exception:
            continue
        out["active_days"] += 1 if seen else 0
    return out


@router.get("/focus/hq")
async def hq(request: Request):
    denied = _local_only(request)
    if denied is not None:
        return denied
    prof = _profiles()
    fams = [{"id": "home", "name": "Our family", "buddy": "Bestie", "kind": "Tablet + iPad",
             "usage": _usage(os.path.join(DATA_DIR, "events"))}]
    for pid, p in prof.items():
        if p.get("main"):
            continue
        fams.append({"id": pid, "name": _family_label(pid), "buddy": str(p.get("buddy") or ""),
                     "kind": "Beta family" if p.get("beta") else "Friend", "avatar": str(p.get("avatar") or ""),
                     "created": str(p.get("created") or ""), "expires": str(p.get("expires") or ""),
                     "revoked": bool(p.get("revoked")), "usage": _usage(_event_dir(pid, p))})
    week = (datetime.date.today() - datetime.timedelta(days=6)).isoformat()
    b = _load(BETA_FILE, {})
    inv = b.get("invites") or [] if isinstance(b, dict) else []
    reqs = b.get("requests") or [] if isinstance(b, dict) else []
    keys = {s: sum(1 for i in inv if i.get("status") == s) for s in ("unused", "given", "used", "revoked")}
    waiting = [r for r in reqs if r.get("status") == "waiting"]
    fb = _load(FEEDBACK_FILE, {})
    items = list(reversed((fb.get("items") or []) if isinstance(fb, dict) else []))[:300]
    for it in items:
        it["family"] = _family_label(it.get("profile"))
    return {
        "updated": _now(),
        "totals": {"families": len(fams), "active_week": sum(1 for f in fams if f["usage"]["last"][:10] >= week),
                   "sessions_week": sum(f["usage"]["week"]["session_start"] for f in fams),
                   "checkins_week": sum(f["usage"]["week"]["checkin_heard"] for f in fams),
                   "open_tickets": sum(1 for it in items if it.get("status") == "open")},
        "families": fams,
        "beta": {"keys": keys, "waiting": len(waiting), "waitlist": sum(1 for r in waiting if r.get("waitlist")),
                 "requests": [{"email": r.get("email", ""), "at": r.get("at", ""), "waitlist": bool(r.get("waitlist"))}
                              for r in waiting[-50:]]},
        "tickets": items,
        "sales": {"paying_families": 0, "monthly": 0, "note": "No payments yet - the beta is free. Sales show here once paid plans start."},
    }


@router.post("/focus/hq/ticket")
async def hq_ticket(request: Request):
    denied = _local_only(request)
    if denied is not None:
        return denied
    try:
        b = await request.json()
    except Exception:
        b = {}
    tid = str((b or {}).get("id") or "")
    status = "done" if (b or {}).get("status") == "done" else "open"
    with _lock:
        d = _load(FEEDBACK_FILE, {})
        it = next((x for x in (d.get("items") or []) if x.get("id") == tid), None) if isinstance(d, dict) else None
        if not it:
            return JSONResponse({"error": "no such ticket"}, status_code=404)
        it["status"] = status
        it["updated"] = _now()
        _save(FEEDBACK_FILE, d)
    return {"ok": True}
