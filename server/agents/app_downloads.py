"""Cloud stand-in for the PC's agents/app_downloads.py (only what agents/focus_buddy.py uses). Claude 2026-12-13.
In the cloud every Focus request must carry a family key; Alex's own app key (when her devices move here) is checked
against FOCUS_MAIN_APP_KEY_SHA256. There is no password page and no Tailscale path."""
import hashlib
import hmac
import os

from fastapi.responses import JSONResponse, Response


def _app_key_ok(request):
    want = os.environ.get("FOCUS_MAIN_APP_KEY_SHA256", "").strip()
    got = (request.headers.get("x-jkw-app-key") or "").strip()
    return bool(want and got) and hmac.compare_digest(hashlib.sha256(got.encode()).hexdigest(), want)


def _alexa_authed(request):
    return _app_key_ok(request)


def _from_cloudflare(request):
    return True  # everything reaches the cloud server through the Cloudflare tunnel


def _grocery_sync_cfg():
    return {}


def _challenge():
    return JSONResponse({"error": "Not authorized."}, status_code=401)


def _locked_resp():
    return Response("Locked.", status_code=423)
