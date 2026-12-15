"""A family's own buddy picture (owner 2026-12-14 09:37 go; Grok's design 09:36).

POST /api/focus/avatar/custom - parent page only (x-jkw-app-key = the family's PARENT key). Form fields idle, listening,
talking, cheering: 1 to 4 cartoon pictures the parent made with their own AI (PNG / JPEG / WebP, 2 MB each at most).
idle is required; a missing state uses the idle picture. Each picture: a plain background is made see-through (when the
picture has no see-through parts yet), then it is fitted on the same 513x1000 canvas as the built-in buddies (bottom on
one baseline) and saved over the family's own frames in data/focus_buddy/profiles/<pid>/web/img (+ icon-192.png).
The family's previous pictures move to img/_to_delete/<time>/ - never deleted.
POST /api/focus/avatar/custom/reset - back to the buddy picked at join (also moves the custom ones to _to_delete).
the owner's own family ("main" profiles) is never changed. Only this family ever sees its pictures.
The routes are added to agents/focus_buddy.py's router (imported at the end of agents/focus_beta.py). Claude 2026-12-14.
"""
import datetime
import io
import os
import shutil

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .focus_beta import AVATAR_DIR, FRAMES, _limited
from .focus_buddy import DATA_DIR, _key_match, _profiles, router

STATES = ("idle", "listening", "talking", "cheering")
MAX_BYTES = 2 * 1024 * 1024
CANVAS = (513, 1000)


def _family(request):
    """(pid, None) for a beta/friend family's parent key, else (None, error response)."""
    pid, parent = _key_match(request.headers.get("x-jkw-app-key"))
    if not pid or not parent:
        return None, JSONResponse({"error": "This needs the parent page."}, status_code=403)
    p = _profiles().get(pid) or {}
    if pid == "home" or p.get("main"):
        return None, JSONResponse({"error": "Not available for this family."}, status_code=403)
    return pid, None


def _img_dir(pid):
    return os.path.join(DATA_DIR, "profiles", pid, "web", "img")


def _clear_background(im):
    """Make a plain background see-through: flood from the 4 corners over pixels close to the corner colour."""
    from PIL import ImageChops, ImageDraw
    rgb = im.convert("RGB")
    mark = (1, 254, 3)
    for xy in ((0, 0), (rgb.width - 1, 0), (0, rgb.height - 1), (rgb.width - 1, rgb.height - 1)):
        if rgb.getpixel(xy) != mark:
            ImageDraw.floodfill(rgb, xy, mark, thresh=40)
    r, g, b = rgb.split()
    hit = ImageChops.multiply(ImageChops.multiply(r.point(lambda v: 255 if v == mark[0] else 0),
                                                  g.point(lambda v: 255 if v == mark[1] else 0)),
                              b.point(lambda v: 255 if v == mark[2] else 0))
    im.putalpha(ImageChops.subtract(im.getchannel("A"), hit))
    return im


def _fit(data):
    """One uploaded picture -> a 513x1000 RGBA frame (raises ValueError when it isn't a usable picture)."""
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = 40_000_000
    try:
        im = Image.open(io.BytesIO(data))
        fmt = im.format
        im.load()
    except Exception:
        raise ValueError("That file isn't a picture we can use. Please send a PNG, JPG or WebP.")
    if fmt not in ("PNG", "JPEG", "WEBP"):
        raise ValueError("Please send a PNG, JPG or WebP picture.")
    im = im.convert("RGBA")
    im.thumbnail((1200, 1200))
    if im.getchannel("A").getextrema()[0] >= 250:
        im = _clear_background(im)
    box = im.getchannel("A").getbbox()
    if not box:
        raise ValueError("That picture looks empty. Please try another one.")
    im = im.crop(box)
    sc = min(CANVAS[0] * 0.94 / im.width, CANVAS[1] * 0.97 / im.height)
    im = im.resize((max(1, round(im.width * sc)), max(1, round(im.height * sc))), Image.LANCZOS)
    frame = Image.new("RGBA", CANVAS, (0, 0, 0, 0))
    frame.alpha_composite(im, ((CANVAS[0] - im.width) // 2, CANVAS[1] - im.height - 8))
    return frame


def _icon(frame):
    from PIL import Image
    box = frame.getchannel("A").getbbox()
    part = frame.crop(box)
    side = min(part.width, part.height)
    part = part.crop(((part.width - side) // 2, 0, (part.width - side) // 2 + side, side))
    tile = Image.new("RGBA", (192, 192), (236, 233, 255, 255))
    tile.alpha_composite(part.resize((192, 192), Image.LANCZOS))
    return tile


def _move_old(pid):
    d = _img_dir(pid)
    old = os.path.join(d, "_to_delete", datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
    os.makedirs(old, exist_ok=True)
    for name in FRAMES:
        if os.path.isfile(os.path.join(d, name)):
            shutil.move(os.path.join(d, name), os.path.join(old, name))
    icon = os.path.join(d, "..", "icon-192.png")
    if os.path.isfile(icon):
        shutil.copy2(icon, os.path.join(old, "icon-192.png"))


def _save_custom(pid, pictures):
    frames = {s: _fit(pictures[s]) for s in pictures}
    for s in STATES:
        frames.setdefault(s, frames["idle"])
    d = _img_dir(pid)
    os.makedirs(d, exist_ok=True)
    _move_old(pid)
    for s, fr in frames.items():
        tmp = os.path.join(d, "sunny_" + s + ".webp.part")
        fr.save(tmp, "WEBP", quality=90, method=6)
        os.replace(tmp, os.path.join(d, "sunny_" + s + ".webp"))
    # the home-screen icon stays the Focus icon for every family (owner 2026-12-14 16:54), so no icon-192.png here
    return sorted(pictures)


def _reset(pid):
    p = _profiles().get(pid) or {}
    src = os.path.join(AVATAR_DIR, str(p.get("avatar") or ""))
    if not p.get("avatar") or not os.path.isdir(src):
        raise ValueError("This family has no picked buddy to go back to.")
    d = _img_dir(pid)
    os.makedirs(d, exist_ok=True)
    _move_old(pid)
    for name in FRAMES:
        shutil.copy2(os.path.join(src, name), os.path.join(d, name))
    # the home-screen icon stays the Focus icon for every family (owner 2026-12-14 16:54), so no icon-192.png here


@router.post("/focus/avatar/custom")
async def avatar_custom(request: Request):
    pid, err = _family(request)
    if err is not None:
        return err
    if _limited(request, "avatar", 20):
        return JSONResponse({"error": "Too many tries. Please wait an hour and try again."}, status_code=429)
    try:
        form = await request.form()
    except Exception:
        return JSONResponse({"error": "bad request"}, status_code=400)
    pictures = {}
    for s in STATES:
        f = form.get(s)
        if f is None or not hasattr(f, "read"):
            continue
        data = await f.read(MAX_BYTES + 1)
        if not data:
            continue
        if len(data) > MAX_BYTES:
            return JSONResponse({"error": "Each picture must be 2 MB or smaller."}, status_code=400)
        pictures[s] = data
    if "idle" not in pictures:
        return JSONResponse({"error": "Please add at least the main picture."}, status_code=400)
    try:
        used = await run_in_threadpool(_save_custom, pid, pictures)
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    return {"ok": True, "pictures": used}


@router.post("/focus/avatar/custom/reset")
async def avatar_custom_reset(request: Request):
    pid, err = _family(request)
    if err is not None:
        return err
    try:
        await run_in_threadpool(_reset, pid)
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    return {"ok": True}
