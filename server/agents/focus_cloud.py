"""Focus Bestie on the cloud server (owner 2026-12-13 21:06: Vultr Dallas + DeepInfra + R2). Claude 2026-12-13.

Plugs DeepInfra in where the PC uses its own GPU, without changing the PC files:
- the buddy's chat model   -> DeepInfra OpenAI-compatible chat (Qwen3)        replaces focus_buddy_voice.llm_json's URL
- voices (Orpheus, tara...) -> DeepInfra canopylabs/orpheus-3b-0.1-ft          replaces focus_buddy_voice._render_via_server
- speech to text           -> DeepInfra openai/whisper-large-v3-turbo         replaces focus_buddy.transcribe
Settings come from environment variables (see deploy/focus.env.example). The API key is read from a file, never logged.
"""
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid

API = os.environ.get("DEEPINFRA_API", "https://api.deepinfra.com")
CHAT_MODEL = os.environ.get("FOCUS_CHAT_MODEL", "Qwen/Qwen3-Next-80B-A3B-Instruct")
TTS_MODEL = os.environ.get("FOCUS_TTS_MODEL", "canopylabs/orpheus-3b-0.1-ft")
STT_MODEL = os.environ.get("FOCUS_STT_MODEL", "openai/whisper-large-v3-turbo")
TTS_DEFAULT_VOICE = os.environ.get("FOCUS_TTS_VOICE", "tara")
TTS_TEMPERATURE = float(os.environ.get("FOCUS_TTS_TEMPERATURE", "0.6"))  # the PC preset (preset.json) uses 0.6
KEY_FILE = os.environ.get("DEEPINFRA_KEY_FILE", "/srv/focus/secrets/deepinfra_key")


def _key():
    k = os.environ.get("DEEPINFRA_API_KEY", "").strip()
    if k:
        return k
    try:
        with open(KEY_FILE, encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


def _post(url, data, headers, timeout):
    req = urllib.request.Request(url, data=data, headers={"Authorization": "bearer " + _key(), **headers})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def chat_json(system, user, max_tokens=400, timeout=20):
    """Same contract as focus_buddy_voice.llm_json: a dict, or None on any failure."""
    body = {"model": CHAT_MODEL, "temperature": 0.2, "max_tokens": max_tokens,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {"type": "json_object"}}
    try:
        j = _post(API + "/v1/openai/chat/completions", json.dumps(body).encode(), {"Content-Type": "application/json"}, timeout)
        txt = j["choices"][0]["message"]["content"]
        txt = re.sub(r"<think>.*?</think>", "", txt, flags=re.S)
        txt = re.sub(r"^```(json)?|```$", "", txt.strip()).strip()
        return json.loads(txt)
    except Exception as e:
        print("cloud llm fail:", type(e).__name__, str(e)[:200], file=sys.stderr)
        return None


def render(text, path, voice=""):
    """Same contract as focus_buddy_voice._render_via_server: writes a WAV to `path`, returns {"ok": True, "seconds": s}."""
    body = {"input": text, "voice": voice or TTS_DEFAULT_VOICE, "response_format": "wav", "temperature": TTS_TEMPERATURE}
    start = time.monotonic()
    j = _post(API + "/v1/inference/" + TTS_MODEL, json.dumps(body).encode(), {"Content-Type": "application/json"}, 120)
    audio = str(j.get("audio") or "")
    if not audio:
        raise RuntimeError("no audio in reply: " + str(j.get("inference_status"))[:200])
    if audio.startswith("data:"):
        audio = audio.split(",", 1)[1]
    data = base64.b64decode(audio)
    tmp = path + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    seconds = 0.0
    if data[:4] == b"RIFF" and len(data) > 44:  # 16-bit PCM: bytes / (rate * channels * 2)
        rate = int.from_bytes(data[24:28], "little") or 24000
        ch = int.from_bytes(data[22:24], "little") or 1
        seconds = (len(data) - 44) / float(rate * ch * 2)
    return {"ok": True, "seconds": round(seconds, 3), "ms": round((time.monotonic() - start) * 1000)}


def transcribe(path):
    """Same contract as focus_buddy.transcribe: the stripped text, or '' on any failure."""
    try:
        with open(path, "rb") as f:
            audio = f.read()
        b = "----focus" + uuid.uuid4().hex
        parts = [("--%s\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"%s\"\r\nContent-Type: application/octet-stream\r\n\r\n"
                  % (b, os.path.basename(path))).encode() + audio + b"\r\n"]
        for k, v in (("language", "en"), ("task", "transcribe")):
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (b, k, v)).encode())
        data = b"".join(parts) + ("--%s--\r\n" % b).encode()
        j = _post(API + "/v1/inference/" + STT_MODEL, data, {"Content-Type": "multipart/form-data; boundary=" + b}, 60)
        return str(j.get("text") or "").strip()
    except Exception as e:
        print("cloud stt fail:", type(e).__name__, str(e)[:200], file=sys.stderr)
        return ""


def install():
    """Point the Focus modules at DeepInfra. Called once by app.py after the modules are imported."""
    from . import focus_buddy as fb
    from . import focus_buddy_voice as fv
    fb.transcribe = transcribe
    fv.transcribe = transcribe          # focus_buddy_voice imported the name at load time
    fv.llm_json = chat_json
    fv._render_via_server = render
    fv._ensure_server = lambda: None   # no local TTS server in the cloud
