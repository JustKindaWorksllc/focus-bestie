"""Focus Bestie beta keys (owner 2026-12-13 19:43): one shared pool of 25 keys for owner and his wife, one year each from
the day a family uses its key. Also makes the admin link (approve requests, hand out and revoke keys).

    python tools\\focus_web\\beta_keys.py make         first time only: 25 keys + the admin link
    python tools\\focus_web\\beta_keys.py more <n>     add n more keys to the pool
    python tools\\focus_web\\beta_keys.py admin-link   new admin link (the old one stops working)
    python tools\\focus_web\\beta_keys.py list         who has which key (no keys printed)

The plain keys are only in secrets\\focus_beta_codes.json and the printable sheet secrets\\focus_beta_keys.html;
the admin link is in secrets\\focus_beta_admin_link.txt - never paste them into the thread or git.
data\\focus_buddy\\beta.json keeps only hashes (agents/focus_beta.py checks keys against them).
"""
import hashlib
import html
import json
import os
import secrets
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the repo folder
BETA = os.path.join(ROOT, "data", "focus_buddy", "beta.json")
CODES = os.path.join(ROOT, "secrets", "focus_beta_codes.json")
SHEET = os.path.join(ROOT, "secrets", "focus_beta_keys.html")
ADMIN_LINK = os.path.join(ROOT, "secrets", "focus_beta_admin_link.txt")
HOST = os.environ.get("FOCUS_HOST", "http://localhost:8080")
LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O or 1/I, easy to read aloud


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def save(path, d):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=1)
    os.replace(tmp, path)


def code_hash(code8):
    return hashlib.sha256(("focus-beta:" + code8).encode()).hexdigest()


def new_keys(d, codes, n):
    used = set(codes.values())
    for _ in range(n):
        while True:
            c = "".join(secrets.choice(LETTERS) for _ in range(8))
            if c not in used:
                break
        used.add(c)
        iid = "k%02d" % (len(d["invites"]) + 1)
        d["invites"].append({"id": iid, "code_sha256": code_hash(c), "status": "unused"})
        codes[iid] = "BETA-" + c[:4] + "-" + c[4:]


def admin_link(d):
    key = secrets.token_urlsafe(24)
    d["admin_key_sha256"] = hashlib.sha256(key.encode()).hexdigest()
    with open(ADMIN_LINK, "w", encoding="utf-8") as f:
        f.write(HOST + "/api/focus/beta/admin/" + key + "/\n")


def sheet(codes):
    cards = "".join('<div class="card"><b>Focus Bestie beta key</b><div class="code">' + html.escape(c) + '</div>'
                    '<div>Sign up at<br>' + HOST + '/api/focus/join</div><small>' + iid + ' - free for one year from sign-up</small></div>'
                    for iid, c in codes.items())
    page = ('<!doctype html><meta charset="utf-8"><title>Focus Bestie beta keys</title><style>'
            'body{font-family:system-ui,sans-serif;margin:16px}.card{display:inline-block;width:300px;margin:6px;padding:14px;'
            'border:2px dashed #7a5cff;border-radius:12px;vertical-align:top}.code{font:700 1.5rem monospace;margin:8px 0;'
            'letter-spacing:2px}small{color:#666}@media print{.card{break-inside:avoid}}</style>'
            '<h1>Focus Bestie beta keys</h1><p>Each key works once. Keep this page private.</p>' + cards)
    with open(SHEET, "w", encoding="utf-8") as f:
        f.write(page)


def main(argv):
    d = load(BETA, {"invites": [], "requests": []})
    d.setdefault("invites", [])
    d.setdefault("requests", [])
    codes = load(CODES, {})
    cmd = argv[0] if argv else ""
    if cmd == "make":
        if d["invites"]:
            sys.exit("keys already made - use 'more <n>' to add keys")
        new_keys(d, codes, 25)
        admin_link(d)
    elif cmd == "more" and len(argv) > 1 and argv[1].isdigit() and 0 < int(argv[1]) <= 100:
        new_keys(d, codes, int(argv[1]))
    elif cmd == "admin-link":
        admin_link(d)
    elif cmd == "list":
        for i in d["invites"]:
            print(i["id"], i.get("status"), i.get("given_to") or "", i.get("redeemed") or "", i.get("expires") or "")
        print(sum(1 for i in d["invites"] if i.get("status") == "unused"), "keys left in the pool")
        return
    else:
        sys.exit(__doc__)
    save(BETA, d)
    save(CODES, codes)
    sheet(codes)
    print("done:", len(d["invites"]), "keys. Printable sheet:", SHEET, "- admin link saved to", ADMIN_LINK)


if __name__ == "__main__":
    main(sys.argv[1:])
