"""Share links from the parent page (owner 2026-12-14 16:06; the second parent uses the same parent link, 16:07).

POST /api/focus/links - parent page only (x-jkw-app-key = the family's PARENT key) -> {"kid_path": "/api/focus/web/<kid key>/"},
  or {"kid_path": ""} for a family that signed up before kid links were kept. The parent page shows it as a QR code for the
  kid's tablet or phone. The parent page shares its own address for the second parent.
POST /api/focus/links/new-kid - parent page only: a new kid link for that family. The old kid link stops working.
Kid keys are kept in the secrets folder (focus_kid_links.json, like the beta codes); profiles.json keeps only their hashes.
the owner's own family ("main" profiles) is never changed. The routes are added to agents/focus_buddy.py's router (imported at
the end of agents/focus_beta.py). Claude 2026-12-14.
"""
import datetime
import json
import os
import secrets
import threading

from fastapi import Request
from fastapi.responses import JSONResponse

from .focus_beta import _limited, _load, _lock as _beta_lock, _save, _sha
from .focus_buddy import PROFILES_FILE, _key_match, _profiles, router

LINKS_FILE = os.path.join(os.environ.get("FOCUS_SECRETS_DIR", r"(local path)"), "focus_kid_links.json")
_links_lock = threading.Lock()


def _links():
    d = _load(LINKS_FILE, {})
    return d if isinstance(d, dict) else {}


def remember(pid, kid_key):
    """Called at sign-up (agents/focus_beta.py) so the parent page can show the kid link later."""
    with _links_lock:
        d = _links()
        d[pid] = kid_key
        _save(LINKS_FILE, d)


def _family(request):
    """(pid, None) for a beta/friend family's parent key, else (None, error response)."""
    pid, parent = _key_match(request.headers.get("x-jkw-app-key"))
    if not pid or not parent:
        return None, JSONResponse({"error": "This needs the parent page."}, status_code=403)
    if (_profiles().get(pid) or {}).get("main"):
        return None, JSONResponse({"error": "Not available for this family."}, status_code=403)
    return pid, None


def _path(key):
    return ("/api/focus/web/" + key + "/") if key else ""


@router.post("/focus/links")
async def focus_links(request: Request):
    pid, err = _family(request)
    if err is not None:
        return err
    return {"kid_path": _path(str(_links().get(pid) or ""))}


@router.post("/focus/links/new-kid")
async def focus_links_new_kid(request: Request):
    pid, err = _family(request)
    if err is not None:
        return err
    if _limited(request, "newkid", 10):
        return JSONResponse({"error": "Too many new links from here. Please try again later."}, status_code=429)
    key = secrets.token_urlsafe(24)
    with _beta_lock:
        prof = _load(PROFILES_FILE, {"profiles": {}})
        p = (prof.get("profiles") or {}).get(pid)
        if not isinstance(p, dict):
            return JSONResponse({"error": "Family not found."}, status_code=404)
        p["key_sha256"] = _sha(key)
        p["kid_link_new"] = datetime.datetime.now().isoformat(timespec="seconds")
        _save(PROFILES_FILE, prof)
    remember(pid, key)
    return {"kid_path": _path(key)}
