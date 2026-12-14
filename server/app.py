"""Focus Bestie stand-alone server for the cloud (owner 2026-12-13 21:06: Vultr Dallas 2 GB + DeepInfra + R2).
Claude 2026-12-13. Runs the same Focus code as the PC Master (agents/focus_buddy*.py, focus_beta.py, focus_hq.py,
copied by tools/focus_cloud/build_server.py) with DeepInfra for chat, voices and speech (agents/focus_cloud.py).

Start: uvicorn app:app --host 127.0.0.1 --port 8080   (the Cloudflare tunnel on the server forwards to it)
"""
import os

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse

from agents import focus_buddy, focus_buddy_voice, focus_cloud
from agents import focus_beta, focus_hq

focus_cloud.install()

app = FastAPI(title="Focus Bestie", docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(focus_buddy.router, prefix="/api")
app.include_router(focus_buddy_voice.router, prefix="/api")

HQ_PAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pages", "focus.html")


@app.get("/healthz")
def healthz():
    return {"ok": True}


# The team dashboard. On the PC it is PC/Tailscale-only; here everything arrives through Cloudflare, so it sits
# behind the same secret admin link as the beta admin page: /api/focus/hq/<admin key>/
def _no_cf_request():
    return Request({"type": "http", "method": "GET", "path": "/api/focus/hq", "headers": [(b"host", b"127.0.0.1")],
                    "query_string": b""})


@app.get("/api/focus/hq/{key}")
def hq_root(key: str):
    if not focus_beta._admin_ok(key):
        return JSONResponse({"error": "not found"}, status_code=404)
    return RedirectResponse(f"/api/focus/hq/{key}/", status_code=302)


@app.get("/api/focus/hq/{key}/")
def hq_page(key: str):
    if not focus_beta._admin_ok(key):
        return JSONResponse({"error": "not found"}, status_code=404)
    return FileResponse(HQ_PAGE, media_type="text/html", headers={"Cache-Control": "no-cache"})


@app.get("/api/focus/hq/{key}/data")
async def hq_data(key: str):
    if not focus_beta._admin_ok(key):
        return JSONResponse({"error": "not found"}, status_code=404)
    return await focus_hq.hq(_no_cf_request())


@app.post("/api/focus/hq/{key}/ticket")
async def hq_ticket(key: str, request: Request):
    if not focus_beta._admin_ok(key):
        return JSONResponse({"error": "not found"}, status_code=404)
    body = await request.body()

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}
    inner = Request({"type": "http", "method": "POST", "path": "/api/focus/hq/ticket", "query_string": b"",
                     "headers": [(b"host", b"127.0.0.1"), (b"content-type", b"application/json")]}, receive)
    return await focus_hq.hq_ticket(inner)


@app.post("/api/focus/hq/{key}/notices")
def hq_notices(key: str):
    """The PC takes the queued feedback notices (family number only, never the parent's words) to post in the Team Room."""
    if not focus_beta._admin_ok(key):
        return JSONResponse({"error": "not found"}, status_code=404)
    from agents import teamroom
    with teamroom._lock:
        try:
            with open(teamroom.OUTBOX, encoding="utf-8") as f:
                lines = [ln for ln in f.read().splitlines() if ln.strip()]
            with open(teamroom.OUTBOX + ".taken", "a", encoding="utf-8") as f:   # kept as a log
                f.write("".join(ln + "\n" for ln in lines))
            open(teamroom.OUTBOX, "w", encoding="utf-8").close()
        except FileNotFoundError:
            lines = []
    import json
    return {"notices": [json.loads(ln) for ln in lines]}
