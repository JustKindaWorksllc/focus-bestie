"""Add a friend profile for the Focus Bestie iPhone web version, or rename one (owner 2026-12-10).

    python tools\\focus_web\\add_friend.py <id> "<name>"          new friend: prints where the link was saved
    python tools\\focus_web\\add_friend.py <id> "<name>" --rename name change only (same link)
    python tools\\focus_web\\add_friend.py <id> --parent-link      new parent link for a friend (the old parent link stops working)
    python tools\\focus_web\\add_friend.py <id> "Alex" --main     another device of Alex's (her iPad, owner 2026-12-10 19:10):
                                                                 uses Alex's own data and Bestie; no parent link (owner uses
                                                                 the Android parent app)
    python tools\\focus_web\\add_friend.py --list

The kid link (it holds the friend's key) is saved to secrets\\focus_<id>_link.txt and the parent link (a separate
parent key) to secrets\\focus_<id>_parent_link.txt - never paste them into the thread or git. Only the parent link
opens the parent page and can start/stop sessions or change saved tasks and routines (Grok/owner 2026-12-10).
Only hashes of the keys are kept in data\\focus_buddy\\profiles.json. A friend's data: data\\focus_buddy\\profiles\\<id>.
"""
import hashlib
import json
import os
import re
import secrets
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the repo folder
PROFILES = os.path.join(ROOT, "data", "focus_buddy", "profiles.json")
HOST = os.environ.get("FOCUS_HOST", "http://localhost:8080")


def load():
    try:
        with open(PROFILES, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {"profiles": {}}


def save(d):
    tmp = PROFILES + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=1)
    os.replace(tmp, PROFILES)


def parent_link(d, pid):
    """Make a new parent key for pid, save its link to secrets, keep only its hash. Returns the link file."""
    key = secrets.token_urlsafe(24)
    d["profiles"][pid]["parent_key_sha256"] = hashlib.sha256(key.encode()).hexdigest()
    link_file = os.path.join(ROOT, "secrets", "focus_" + pid + "_parent_link.txt")
    with open(link_file, "w", encoding="utf-8") as f:
        f.write(HOST + "/api/focus/web/" + key + "/parent/\n")
    return link_file


def main(argv):
    d = load()
    if argv[:1] == ["--list"]:
        for pid, p in d["profiles"].items():
            print(pid, "-", p.get("name"), "- created", p.get("created", "?"),
                  "- parent link: " + ("yes" if p.get("parent_key_sha256") else "no"),
                  "- Alex's own data" if p.get("main") else "")
        return
    if argv[1:2] == ["--parent-link"]:
        if argv[0] not in d["profiles"]:
            sys.exit("no profile " + argv[0])
        link_file = parent_link(d, argv[0])
        save(d)
        print("parent link for", argv[0], "saved to", link_file)
        return
    if len(argv) < 2 or not re.fullmatch(r"[a-z0-9_-]{1,32}", argv[0]) or argv[0] == "home":
        sys.exit(__doc__)
    pid, name = argv[0], " ".join(argv[1].split())[:40]
    if "--rename" in argv[2:]:
        if pid not in d["profiles"]:
            sys.exit("no profile " + pid)
        d["profiles"][pid]["name"] = name
        save(d)
        print("renamed", pid, "->", name, "(new name shows on a fresh install; in the app: Settings > name)")
        return
    if pid in d["profiles"]:
        sys.exit(pid + " already exists - use --rename, or pick another id")
    key = secrets.token_urlsafe(24)
    d["profiles"][pid] = {"name": name, "key_sha256": hashlib.sha256(key.encode()).hexdigest(),
                          "created": __import__("datetime").date.today().isoformat()}
    link_file = os.path.join(ROOT, "secrets", "focus_" + pid + "_link.txt")
    with open(link_file, "w", encoding="utf-8") as f:
        f.write(HOST + "/api/focus/web/" + key + "/\n")
    if "--main" in argv[2:]:
        d["profiles"][pid].update({"main": True, "buddy": "Bestie"})
        save(d)
        print("added", pid, "(" + name + ", Alex's own data) - link saved to", link_file)
        return
    parent_file = parent_link(d, pid)
    save(d)
    print("added", pid, "(" + name + ") - kid link saved to", link_file, "- parent link saved to", parent_file)


if __name__ == "__main__":
    main(sys.argv[1:])
