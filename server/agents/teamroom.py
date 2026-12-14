"""Cloud stand-in for the Team Room (it lives on the PC). Feedback notices are queued in a file; the PC fetches them
from /api/focus/hq/<admin key>/notices while it is on and posts them (never the parent's words)."""
import datetime
import json
import os
import threading

OUTBOX = os.path.join(os.environ.get("FOCUS_DATA_DIR", "/srv/focus/data/focus_buddy"), "teamroom_outbox.jsonl")
_lock = threading.Lock()


def add_message(tid, author, text, source=None, watch=True, files=None):
    rec = {"at": datetime.datetime.now().isoformat(timespec="seconds"), "thread": tid, "author": author, "text": text}
    with _lock, open(OUTBOX, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")
    return rec
