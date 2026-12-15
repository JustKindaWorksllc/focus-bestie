"""Focus Buddy public beta (owner 2026-12-13 19:43-19:46).

- 25 beta keys, one shared pool for owner and his wife; each key gives one family one year from the day it is redeemed.
- /api/focus/join: a parent enters a key, picks one of 10 avatars (5 boy, 5 girl) and names it -> a new profile with its
  own kid link and parent link. Sunny stays Alex's only.
- /api/focus/beta: a request form; requests wait until owner or his wife approve them on the admin page.
- /api/focus/beta/admin/<admin key>/: the admin page (approve or decline requests, hand out a key, revoke a key).

The routes are added to agents/focus_buddy.py's router (imported at the end of that file).
Data: data/focus_buddy/beta.json (only hashes of keys), avatars in data/focus_buddy/avatars/<id>/, pages in
data/focus_buddy/beta_web/. The plain keys live only in secrets/focus_beta_codes.json (made by tools/focus_web/beta_keys.py).
"""
import datetime
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import threading
import time

from fastapi import Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

from .focus_buddy import DATA_DIR, PROFILES_FILE, VOICES, _PID_RE, router

BETA_FILE = os.path.join(DATA_DIR, "beta.json")
AVATAR_DIR = os.path.join(DATA_DIR, "avatars")
PAGES_DIR = os.path.join(DATA_DIR, "beta_web")
CODES_FILE = os.path.join(os.environ.get("FOCUS_SECRETS_DIR", "/srv/focus/secrets"), "focus_beta_codes.json")  # cloud build
# Cloudflare Turnstile ("I'm human" check, Grok 19:45): on once this file has {"site_key": ..., "secret": ...}.
TURNSTILE_FILE = os.path.join(os.environ.get("FOCUS_SECRETS_DIR", "/srv/focus/secrets"), "focus_turnstile.json")  # cloud build
DEVICES = ("iPad", "iPhone", "Android", "Other")
HOST = os.environ.get("FOCUS_HOST", "http://localhost:8080")  # cloud build: links in join/approval messages
BETA_DAYS = 365
FRAMES = ("sunny_idle.webp", "sunny_talking.webp", "sunny_listening.webp", "sunny_cheering.webp")
_ORIGINS = tuple(o.strip() for o in os.environ.get("FOCUS_FORM_ORIGINS", "").split(",") if o.strip())  # sites allowed to post the beta form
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


def _beta():
    d = _load(BETA_FILE, {})
    if not isinstance(d, dict):
        d = {}
    d.setdefault("invites", [])
    d.setdefault("requests", [])
    return d


def _sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def _norm_code(code):
    """'beta-7kq3-m9xd', 'BETA 7KQ3 M9XD' and '7KQ3M9XD' are the same key."""
    c = re.sub(r"[^A-Z0-9]", "", str(code or "").upper())
    return c[4:] if c.startswith("BETA") and len(c) == 12 else c


def code_hash(code):
    return _sha("focus-beta:" + _norm_code(code))


def _clean(value, n):
    return " ".join(str(value or "").split())[:n]


def _consent():
    """Parent consent asked at join (S28). Off until owner OKs the Privacy Policy + Beta Terms: beta.json "consent"
    = {"required": true, "version": "2026-12-xx", "privacy_url": "...", "terms_url": "..."}."""
    c = _beta().get("consent") or {}
    if not isinstance(c, dict):
        c = {}
    return {"required": bool(c.get("required")), "version": str(c.get("version") or "")[:40],
            "privacy_url": str(c.get("privacy_url") or "")[:300], "terms_url": str(c.get("terms_url") or "")[:300]}


def _now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def _limited(request, what, n, per=3600):
    """True when this address already did `what` n times in the last `per` seconds."""
    ip = request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "?")
    now = time.time()
    hits = [t for t in _hits.get((what, ip), []) if now - t < per]
    if len(hits) >= n:
        _hits[(what, ip)] = hits
        return True
    hits.append(now)
    _hits[(what, ip)] = hits
    return False


def _avatars():
    a = _load(os.path.join(AVATAR_DIR, "avatars.json"), [])
    return [x for x in a if isinstance(x, dict) and _PID_RE.fullmatch(str(x.get("id") or ""))] if isinstance(a, list) else []


def _admin_ok(key):
    h = str(_beta().get("admin_key_sha256") or "")
    return bool(h) and len(key or "") >= 16 and hmac.compare_digest(h, _sha(key))


def _page(name):
    with open(os.path.join(PAGES_DIR, name), "rb") as f:
        return Response(f.read(), media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})


def _cors(request, resp):
    origin = request.headers.get("origin") or ""
    if origin in _ORIGINS:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return resp


def _nf():
    return JSONResponse({"error": "not found"}, status_code=404)


def _turnstile():
    t = _load(TURNSTILE_FILE, {})
    return t if isinstance(t, dict) and t.get("site_key") and t.get("secret") else {}


def _turnstile_ok(token, ip):
    t = _turnstile()
    if not t:
        return True  # no Turnstile keys yet: the hidden field and the rate limit still guard the form
    try:
        import urllib.parse
        import urllib.request
        data = urllib.parse.urlencode({"secret": t["secret"], "response": str(token or ""), "remoteip": ip}).encode()
        with urllib.request.urlopen("https://challenges.cloudflare.com/turnstile/v0/siteverify", data, timeout=8) as r:
            return bool(json.loads(r.read()).get("success"))
    except Exception:
        return False


def _keys_left(d):
    return sum(1 for i in d["invites"] if i.get("status") == "unused")


def family_label(pid, email=True):
    """How the team sees a family (owner 2026-12-13 21:08: never a child's name): the parent's email when we have one
    (email=True), otherwise a family number - "Beta family 07", "Friend family 1", or "Our family" for the owner's own."""
    p = _load(PROFILES_FILE, {"profiles": {}}).get("profiles", {}).get(pid) or {}
    if pid == "home" or p.get("main"):
        return "Our family"
    inv = next((i for i in _beta()["invites"] if i.get("profile") == pid and pid), None)
    if inv:
        m = re.search(r"[^<>\s]+@[^<>\s]+", str(inv.get("given_to") or "")) if email else None
        return m.group(0) if m else "Beta family " + str(inv.get("id") or "").lstrip("k")
    n = re.sub(r"\D", "", str(pid or ""))
    return "Friend family " + (n or str(pid or "?"))


# ------------------------------------------------------------------ avatars (public)

@router.get("/focus/avatars")
async def beta_avatars():
    return {"avatars": [{k: a.get(k) for k in ("id", "gender", "name")} for a in _avatars()]}


@router.get("/focus/avatars/{aid}/{name}")
async def beta_avatar_file(aid: str, name: str):
    if not any(a["id"] == aid for a in _avatars()) or name not in FRAMES + ("icon-192.png",):
        return _nf()
    path = os.path.join(AVATAR_DIR, aid, name)
    if not os.path.isfile(path):
        return _nf()
    with open(path, "rb") as f:
        data = f.read()
    return Response(data, media_type="image/webp" if name.endswith(".webp") else "image/png",
                    headers={"Cache-Control": "public, max-age=86400"})


# ------------------------------------------------------------------ sign-up with a beta key (public)

@router.get("/focus/join")
async def beta_join_page():
    return _page("join.html")


@router.get("/focus/join/consent")
async def beta_join_consent():
    return _consent()


@router.post("/focus/join")
async def beta_join(request: Request):
    if _limited(request, "join", 20):
        return JSONResponse({"error": "Too many tries. Please wait an hour and try again."}, status_code=429)
    try:
        b = await request.json()
    except Exception:
        return JSONResponse({"error": "bad request"}, status_code=400)
    if not isinstance(b, dict):
        return JSONResponse({"error": "bad request"}, status_code=400)
    kid = _clean(b.get("kid"), 40)
    av = next((a for a in _avatars() if a["id"] == str(b.get("avatar") or "")), None)
    if not kid or not av:
        return JSONResponse({"error": "Please add your child's first name and pick a buddy."}, status_code=400)
    consent = _consent()
    if consent["required"] and (b.get("consent") is not True or str(b.get("consent_version") or "") != consent["version"]):
        return JSONResponse({"error": "Please check the box to agree to the Privacy Policy and Beta Terms."}, status_code=400)
    buddy = _clean(b.get("buddy"), 20)
    if not buddy or buddy.lower() == "sunny":  # Sunny stays Alex's only (owner 2026-12-13 19:43)
        buddy = _clean(av.get("name"), 20) or "Buddy"
    code = _norm_code(b.get("code"))
    h = code_hash(code)
    with _lock:
        d = _beta()
        inv = next((i for i in d["invites"] if hmac.compare_digest(str(i.get("code_sha256") or ""), h)), None)
        if len(code) != 8 or not inv:
            return JSONResponse({"error": "That beta key doesn't work. Check the letters and try again."}, status_code=403)
        if inv.get("status") not in ("unused", "given"):
            return JSONResponse({"error": "That beta key has already been used."}, status_code=403)
        prof = _load(PROFILES_FILE, {"profiles": {}})
        prof.setdefault("profiles", {})
        pid = "b" + secrets.token_hex(4)
        while pid in prof["profiles"]:
            pid = "b" + secrets.token_hex(4)
        kid_key, parent_key = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        today = datetime.date.today()
        expires = (today + datetime.timedelta(days=BETA_DAYS)).isoformat()
        web = os.path.join(DATA_DIR, "profiles", pid, "web")
        os.makedirs(os.path.join(web, "img"), exist_ok=True)
        for f in FRAMES:
            shutil.copy2(os.path.join(AVATAR_DIR, av["id"], f), os.path.join(web, "img", f))
        # no icon-192.png in the family's folder: every family gets the Focus home-screen icon (owner 2026-12-14 16:54)
        prof["profiles"][pid] = {"name": kid, "buddy": buddy, "avatar": av["id"],
                                 "voice": av.get("voice") if av.get("voice") in VOICES else "",
                                 "key_sha256": _sha(kid_key), "parent_key_sha256": _sha(parent_key),
                                 "created": today.isoformat(), "beta": inv["id"], "expires": expires}
        _save(PROFILES_FILE, prof)
        inv.update({"status": "used", "profile": pid, "redeemed": _now(), "expires": expires})
        if consent["required"]:   # the parent's consent record (time + version of the documents they agreed to)
            prof["profiles"][pid]["consent"] = inv["consent"] = {"at": _now(), "version": consent["version"]}
            _save(PROFILES_FILE, prof)
        _save(BETA_FILE, d)
    try:  # the parent page can show the kid link as a QR code later (owner 2026-12-14 16:06): agents/focus_links.py
        from . import focus_links
        focus_links.remember(pid, kid_key)
    except Exception as e:
        print("focus kid link not kept:", e, flush=True)
    return {"kid_link": HOST + "/api/focus/web/" + kid_key + "/",
            "parent_link": HOST + "/api/focus/web/" + parent_key + "/parent/",
            "kid": kid, "buddy": buddy, "expires": expires}


# ------------------------------------------------------------------ beta request form (public; waits for approval)

@router.get("/focus/beta")
async def beta_form_page():
    return _page("beta.html")


@router.get("/focus/beta/status")
async def beta_status(request: Request):
    """For the form (here or on example.com): open = keys left; full = the form becomes a waitlist."""
    return _cors(request, JSONResponse({"open": _keys_left(_beta()) > 0, "turnstile": _turnstile().get("site_key", "")}))


@router.options("/focus/beta/request")
async def beta_request_options(request: Request):
    return _cors(request, Response(status_code=204))


@router.post("/focus/beta/request")
async def beta_request(request: Request):
    if _limited(request, "request", 5):
        return _cors(request, JSONResponse({"error": "Too many requests from here. Please try again later."}, status_code=429))
    try:
        b = await request.json()
    except Exception:
        b = None
    if not isinstance(b, dict):
        return _cors(request, JSONResponse({"error": "bad request"}, status_code=400))
    if _clean(b.get("website"), 200):  # hidden field people never see: a bot filled it in
        return _cors(request, JSONResponse({"ok": True}))
    ip = request.headers.get("cf-connecting-ip") or ""
    if not await run_in_threadpool(_turnstile_ok, b.get("turnstile"), ip):
        return _cors(request, JSONResponse({"error": "Please finish the 'I'm human' check and try again."}, status_code=403))
    f = {k: _clean(b.get(k), n) for k, n in (("parent", 60), ("email", 120), ("kid", 40), ("age", 10), ("device", 20), ("note", 500))}
    f["device"] = f["device"] if f["device"] in DEVICES else ""
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", f["email"]):  # only the email is needed (owner 20:25)
        return _cors(request, JSONResponse({"error": "Please add an email we can reach you at."}, status_code=400))
    with _lock:
        d = _beta()
        if sum(1 for r in d["requests"] if r.get("status") == "waiting") >= 200:
            return _cors(request, JSONResponse({"error": "The beta list is full right now. Please try again later."}, status_code=429))
        waitlist = _keys_left(d) == 0  # all keys handed out: the request joins the waitlist (Grok 19:45)
        d["requests"].append({"id": "r" + secrets.token_hex(4), "at": _now(), "status": "waiting", "waitlist": waitlist, **f})
        _save(BETA_FILE, d)
        waiting = sum(1 for r in d["requests"] if r.get("status") == "waiting")
    try:  # Team Room notice, counts only (owner 2026-12-14 14:56): agents/focus_beta_mail.py
        from . import focus_beta_mail
        threading.Thread(target=focus_beta_mail.notify_new_request, args=(waitlist, waiting), daemon=True).start()
    except Exception as e:
        print("focus beta notice not started:", e, flush=True)
    return _cors(request, JSONResponse({"ok": True, "waitlist": waitlist}))


# ------------------------------------------------------------------ admin page (owner and his wife; secret admin link)

@router.get("/focus/beta/admin/{key}")
async def beta_admin_root(key: str):
    if not _admin_ok(key):
        return _nf()
    return RedirectResponse(f"/api/focus/beta/admin/{key}/", status_code=302)


@router.get("/focus/beta/admin/{key}/")
async def beta_admin_page(key: str):
    if not _admin_ok(key):
        return _nf()
    return _page("admin.html")


@router.get("/focus/beta/admin/{key}/data")
async def beta_admin_data(key: str):
    if not _admin_ok(key):
        return _nf()
    d = _beta()
    codes = _load(CODES_FILE, {})
    profiles = _load(PROFILES_FILE, {"profiles": {}}).get("profiles") or {}
    invites = []
    for i in d["invites"]:
        x = {k: i.get(k) for k in ("id", "status", "given_to", "given_by", "given_at", "request", "redeemed", "expires", "revoked_by", "emailed_at")}
        if i.get("status") in ("unused", "given"):
            x["code"] = codes.get(i.get("id"), "")
        p = profiles.get(i.get("profile") or "") or {}
        if p:
            x["kid"], x["buddy"], x["avatar"] = family_label(i.get("profile")), p.get("buddy"), p.get("avatar")
        invites.append(x)
    return {"invites": invites, "requests": d["requests"][-300:], "join": HOST + "/api/focus/join",
            "form": HOST + "/api/focus/beta"}


async def _admin_body(request):
    try:
        b = await request.json()
    except Exception:
        b = None
    return b if isinstance(b, dict) else {}


@router.post("/focus/beta/admin/{key}/give")
async def beta_admin_give(key: str, request: Request):
    """Approve a waiting request ({"request": id}) or hand a key to someone directly ({"to": "name"}); {"by": who}."""
    if not _admin_ok(key):
        return _nf()
    b = await _admin_body(request)
    by = _clean(b.get("by"), 30)
    with _lock:
        d = _beta()
        req = None
        if b.get("request"):
            req = next((r for r in d["requests"] if r.get("id") == b.get("request") and r.get("status") == "waiting"), None)
            if not req:
                return JSONResponse({"error": "That request is not waiting any more."}, status_code=404)
        if req:
            to = (req["parent"] + " <" + req["email"] + ">") if req.get("parent") else req["email"]
        else:  # a key for someone owner adds by hand: name + email (owner 2026-12-14 14:56)
            gname, gmail = _clean(b.get("to"), 80), _clean(b.get("email"), 120)
            if gmail and not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", gmail):
                return JSONResponse({"error": "That email address doesn't look right."}, status_code=400)
            to = (gname + " <" + gmail + ">") if (gname and gmail) else (gname or gmail)
        if not to:
            return JSONResponse({"error": "Who is this key for?"}, status_code=400)
        inv = next((i for i in d["invites"] if i.get("status") == "unused"), None)
        if not inv:
            return JSONResponse({"error": "All beta keys are handed out."}, status_code=409)
        inv.update({"status": "given", "given_to": to, "given_by": by, "given_at": _now(), "request": req["id"] if req else ""})
        if req:
            req.update({"status": "approved", "invite": inv["id"], "decided_by": by, "decided_at": _now()})
        _save(BETA_FILE, d)
    code = _load(CODES_FILE, {}).get(inv["id"], "")
    name = (req.get("parent") or "") if req else _clean(b.get("to"), 80)
    name = name.split(" ")[0] if (name and "@" not in name) else "there"
    from . import focus_beta_mail
    subject, message = focus_beta_mail.key_email(name, code)
    out = {"invite": inv["id"], "code": code, "to": to, "subject": subject, "message": message}
    # the owner's Approve / Give click sends this one email from hello@ (owner 2026-12-14 14:56)
    out.update(await run_in_threadpool(focus_beta_mail.send_key_email, to, name, code))
    if out.get("emailed"):
        with _lock:
            d = _beta()
            for i in d["invites"]:
                if i.get("id") == inv["id"]:
                    i["emailed_at"] = _now()
            _save(BETA_FILE, d)
    return out


@router.post("/focus/beta/admin/{key}/decline")
async def beta_admin_decline(key: str, request: Request):
    if not _admin_ok(key):
        return _nf()
    b = await _admin_body(request)
    with _lock:
        d = _beta()
        req = next((r for r in d["requests"] if r.get("id") == b.get("request") and r.get("status") == "waiting"), None)
        if not req:
            return JSONResponse({"error": "That request is not waiting any more."}, status_code=404)
        req.update({"status": "declined", "decided_by": _clean(b.get("by"), 30), "decided_at": _now()})
        _save(BETA_FILE, d)
    return {"ok": True}


@router.post("/focus/beta/admin/{key}/revoke")
async def beta_admin_revoke(key: str, request: Request):
    """A key that is passed around or no longer wanted: it stops working, and a family that used it loses access."""
    if not _admin_ok(key):
        return _nf()
    b = await _admin_body(request)
    with _lock:
        d = _beta()
        inv = next((i for i in d["invites"] if i.get("id") == b.get("invite") and i.get("status") != "revoked"), None)
        if not inv:
            return JSONResponse({"error": "No such key."}, status_code=404)
        if inv.get("profile"):
            prof = _load(PROFILES_FILE, {"profiles": {}})
            p = (prof.get("profiles") or {}).get(inv["profile"])
            if p is not None:
                p["revoked"] = True
                _save(PROFILES_FILE, prof)
        inv.update({"status": "revoked", "revoked_by": _clean(b.get("by"), 30), "revoked_at": _now()})
        _save(BETA_FILE, d)
    return {"ok": True}

# Parent feedback + the team's Focus Buddy dashboard (owner 2026-12-13 20:43): agents/focus_hq.py
try:
    from . import focus_hq  # noqa: F401
except Exception as _e:
    print("focus feedback/dashboard routes not loaded:", _e, flush=True)

# A family's own buddy picture from the parent's own AI (owner 2026-12-14 09:37): agents/focus_custom_avatar.py
try:
    from . import focus_custom_avatar  # noqa: F401
except Exception as _e:
    print("focus custom avatar routes not loaded:", _e, flush=True)

# Parent "delete our data" request (privacy policy 2026-12-14): agents/focus_delete_request.py
try:
    from . import focus_delete_request  # noqa: F401
except Exception as _e:
    print("focus delete request route not loaded:", _e, flush=True)

# Share links from the parent page: QR codes for the kid's device and the second parent (owner 2026-12-14 16:06)
try:
    from . import focus_links  # noqa: F401
except Exception as _e:
    print("focus share links routes not loaded:", _e, flush=True)
