"""Parent "delete our data" request (privacy policy 2026-12-14: a parent can ask us to delete their family's data; we
answer within 10 business days).

POST /api/focus/delete-request - parent page only (x-jkw-app-key = the family's PARENT key), body {"confirm": true}.
Saves a ticket in data/focus_buddy/feedback.json (kind "delete", due date = 10 business days) and posts a short notice
in the Focus Bestie Team Room thread (a family number, never a child's name, never the parent's words). Nothing is moved
here: the team moves the family's data to _to_delete and marks the ticket done on the dashboard (/hq/focus.html).
A second press while the family's request is still open returns the same ticket.
the owner's own family ("main" profiles) is refused. The route is added to agents/focus_buddy.py's router (imported at the
end of agents/focus_beta.py). Claude 2026-12-14.
"""
import datetime
import threading

from fastapi import Request
from fastapi.responses import JSONResponse

from .focus_custom_avatar import _family
from .focus_hq import FEEDBACK_FILE, HQ_PAGE, _family_label, _load, _lock, _notice, _now, _save
from .focus_buddy import router

BUSINESS_DAYS = 10


def _due(start, days=BUSINESS_DAYS):
    """The date `days` business days (Mon-Fri) after `start`."""
    d = start
    while days > 0:
        d += datetime.timedelta(days=1)
        if d.weekday() < 5:
            days -= 1
    return d.isoformat()


@router.post("/focus/delete-request")
async def delete_request(request: Request):
    pid, denied = _family(request)
    if denied is not None:
        return denied
    try:
        b = await request.json()
    except Exception:
        b = None
    if not isinstance(b, dict) or b.get("confirm") is not True:
        return JSONResponse({"error": "Please confirm first."}, status_code=400)
    with _lock:
        d = _load(FEEDBACK_FILE, {})
        d = d if isinstance(d, dict) else {}
        items = d.setdefault("items", [])
        old = next((x for x in items if x.get("profile") == pid and x.get("kind") == "delete"
                    and x.get("status") == "open"), None)
        if old:
            return {"ok": True, "id": old.get("id"), "due": old.get("due", ""), "again": True}
        n = int(d.get("next") or 1)
        due = _due(datetime.date.today())
        item = {"id": "F" + str(n), "at": _now(), "profile": pid, "kind": "delete", "due": due, "status": "open",
                "text": "DELETE OUR DATA: the parent asked us to delete this family's data. Move the family's data to "
                        "_to_delete, revoke its keys, and mark this ticket done by " + due + " (privacy policy: 10 business days)."}
        d["next"] = n + 1
        items.append(item)
        _save(FEEDBACK_FILE, d)
    label = _family_label(pid, email=False)
    threading.Thread(target=_notice, daemon=True, args=(
        "Parent DELETE-OUR-DATA request " + item["id"] + " from " + label + " - due by " + due +
        " (privacy policy: 10 business days). Details on the Focus Bestie dashboard: " + HQ_PAGE,)).start()
    return {"ok": True, "id": item["id"], "due": due}