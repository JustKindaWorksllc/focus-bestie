"""Focus Buddy beta: the key email + the Team Room notice for new requests (owner 2026-12-14 14:56).

- notify_new_request(): a Team Room notice when someone asks for a beta key. Counts only - never a name,
  an email or anything the family typed (public form text never goes into the Team Room).
- key_email(name, code): the email a family gets with their key and how to start.
- send_key_email(to, name, code): sends it from hello@ through agents/jkw_mail.py. the owner's Approve / Give
  click on the secret admin page is the approval for that one email. Where Gmail is not set up (the cloud
  copy) nothing is sent and the admin page shows the message to copy, as before.
"""
import re

HOST = os.environ.get("FOCUS_HOST", "http://localhost:8080")
GUIDE = "https://example.org/focus-buddy-guide"
THREAD = "focus-buddy"   # where the team notices go (agents/teamroom.py stand-in queues them)
EMAIL_RX = re.compile(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+")
COPY = " Copy the message below and send it yourself."


def notify_new_request(waitlist, waiting):
    try:
        from . import teamroom
        what = "waitlist request" if waitlist else "beta key request"
        teamroom.add_message(THREAD, "focusbuddy",
                             "New Focus Buddy " + what + " (" + str(waiting) + " waiting). "
                             "Approve or decline it on the beta admin page.",
                             source="focus-beta", watch=False)
    except Exception as e:
        print("focus beta notice not posted:", e, flush=True)


def key_email(name, code):
    subject = "Your Focus Buddy beta key"
    body = ("Hi " + (name or "there") + "!\n\n"
            "Here's your Focus Buddy beta key: " + code + "\n\n"
            "Getting started:\n"
            "1. On your phone, open " + HOST + "/api/focus/join\n"
            "2. Enter the key and your child's first name, then pick a buddy and give it a name.\n"
            "3. You'll get two links: one for your child's device and one for your parent page. "
            "Open each link on the device it's for.\n"
            "4. Add each one to the Home Screen so it opens like an app:\n"
            "   - iPhone or iPad (Safari): tap Share, then Add to Home Screen.\n"
            "   - Android (Chrome): tap the three-dot menu, then Install app (it may say Add to Home screen "
            "or Install and create shortcut), then Install.\n"
            "   Easiest way for your child's device: open your parent page, go to Settings > Share and tap "
            "Show a QR code to scan. Point the camera on your child's tablet or phone at the code.\n"
            "   The other parent uses the same parent page: Settings > Share lets you show its QR code or send it "
            "by text or email. If your child's app gets deleted or they get a new device, Settings > Share shows "
            "the QR code again.\n"
            "5. That's it. Your child can use it on their own, with no grown-up needed: they tap Start Focus Session and "
            "just tell their buddy what they need to get done and how long they have (like \"math, reading and pack my "
            "backpack, I have 45 minutes\"). The buddy makes the list, keeps the time and walks them through it, "
            "one task at a time.\n"
            "6. If you like, you can also save tasks and routines on your parent page under Controls, start a session "
            "for them (pick a Done by time, then Start Session) and follow along live. You don't have to.\n\n"
            "A step-by-step guide with pictures: " + GUIDE + "\n\n"
            "The beta is free for one year from the day you sign up. If something doesn't work or you have an idea, "
            "tap Feedback on your parent page or just reply to this email.\n\n"
            "Thanks for helping us test it!\n"
            "The Focus Buddy team\n"
            "Mind on Time, powered by JustKindaWorks LLC")
    return subject, body


def send_key_email(to, name, code):
    """{"emailed": True, "email_to": address} or {"emailed": False, "email_error": why}."""
    m = EMAIL_RX.search(to or "")
    if not m:
        return {"emailed": False, "email_error": "No email address for this key." + COPY}
    addr = m.group(0)
    try:
        from . import jkw_mail
    except Exception:
        return {"emailed": False, "email_error": "Email is not set up on this server." + COPY}
    try:
        if not jkw_mail.can_send():
            return {"emailed": False, "email_error": "Email is not set up on this server." + COPY}
        subject, body = key_email(name, code)
        item = jkw_mail.enqueue(to=[addr], subject=subject, body=body, source="focus-beta",
                                about="Focus Buddy beta key")
        jkw_mail.execute({"mail_id": item["id"]})
        item = jkw_mail.get_item(item["id"]) or {}
        if item.get("status") == "sent":
            return {"emailed": True, "email_to": addr}
        why = item.get("error") or item.get("status") or "unknown"
        return {"emailed": False, "email_error": "The email did not go out (" + str(why)[:200] + ")." + COPY}
    except Exception as e:
        return {"emailed": False, "email_error": "The email did not go out (" + str(e)[:200] + ")." + COPY}
