# Focus Buddy

A talking task buddy for kids with ADHD. The child tells the buddy what they need to get done ("shower, pajamas,
clean my room by 8"), and the buddy turns it into a short list, counts down the time, checks in kindly along the
way, and cheers when everything is done. The child can run it on their own; no grown-up needs to supervise.
A parent page lets a grown-up watch progress, send a reminder, add time,
manage saved tasks and routines, and get alerts if the child runs out of time or sounds upset.

This repository is the source code of the Focus Buddy app. It is released under the MIT license (see LICENSE).
A hosted version is run by JustKindaWorks LLC at [mindontime.com](https://mindontime.com); its servers, keys and
family data are not part of this repository.

## Screenshots

| The child's buddy | Parent page | Make your own buddy |
| --- | --- | --- |
| <img src="docs/screenshots/kid-home.png" width="240" alt="Child's home screen with a cartoon buddy and a Start Focus Session button"> | <img src="docs/screenshots/parent-live.png" width="240" alt="Parent page, first start"> | <img src="docs/screenshots/parent-custom-buddy.png" width="240" alt="Parent screen with a copyable AI prompt and picture upload for a custom buddy"> |

## What's inside

| Folder | What it is |
| --- | --- |
| `server/` | The Focus Buddy server (Python, FastAPI). Families, sessions, reminders, alerts, the buddy's chat, voice and speech-to-text, the parent dashboard, beta sign-up, custom buddy pictures, delete-data requests. |
| `apps/tablet/` | The child's app (plain HTML/JS in `www/`, wrapped with Capacitor for Android). |
| `apps/parent/` | The parent's app (same setup). |
| `tools/` | `build.py` builds the web versions of both apps into `data/`; `add_friend.py` adds a family and makes its links; `beta_keys.py` makes beta sign-up codes. |
| `seed/` | Files a new server starts with: 10 buddy characters (4 poses each) and the join / beta pages. |

## Run it yourself

You need Python 3.12 and, for the buddy's brain and voice, an account with an AI provider that serves an
OpenAI-style chat model, Orpheus text-to-speech and Whisper speech-to-text. The code uses DeepInfra by default.

```bash
git clone <this repo> focus-buddy && cd focus-buddy
python -m venv .venv && . .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r server/requirements.txt

mkdir -p data secrets
cp -r seed/focus_buddy data/                           # shared buddies + join pages
python tools/build.py                                  # builds data/focus_buddy/web from apps/
python tools/add_friend.py fam1 "Sam"                  # a family: kid + parent links land in secrets/

export FOCUS_DATA_DIR=$PWD/data/focus_buddy FOCUS_SECRETS_DIR=$PWD/secrets FOCUS_HOST=http://localhost:8080
export DEEPINFRA_API_KEY=...                           # or put the key in a file and set DEEPINFRA_KEY_FILE
cd server && uvicorn app:app --host 127.0.0.1 --port 8080
```

Open the kid link from `secrets/focus_fam1_link.txt` on the child's tablet or phone (add it to the home screen),
and the parent link from `secrets/focus_fam1_parent_link.txt` on the parent's phone. The links are the keys:
anyone with a link can open that page, so share them privately. Only hashes of the keys are stored on the server.

`server/deploy/` has the systemd units and setup script used for a small Linux server behind a Cloudflare tunnel,
plus an optional nightly backup to S3-compatible storage (`backup_r2.py`).

### Settings (environment variables)

| Name | What it does |
| --- | --- |
| `FOCUS_DATA_DIR` | Folder for families, sessions and the built web apps. |
| `FOCUS_SECRETS_DIR` | Folder for provider keys and beta codes (keep it private). |
| `FOCUS_HOST` | Public address of your server, used in links. |
| `DEEPINFRA_API_KEY` / `DEEPINFRA_KEY_FILE` / `DEEPINFRA_API` | AI provider key (or key file) and API address. |
| `FOCUS_CHAT_MODEL`, `FOCUS_TTS_MODEL`, `FOCUS_STT_MODEL` | Models for the buddy's chat, voice and listening. |
| `FOCUS_TTS_VOICE`, `FOCUS_TTS_TEMPERATURE` | Default buddy voice (`tara`) and its variation. |
| `FOCUS_LLM_URL` | Optional local OpenAI-style chat server. |
| `FOCUS_FORM_ORIGINS` | Comma-separated websites allowed to post the beta sign-up form. |
| `FOCUS_FRIEND_HOST` | Optional host name that accepts family keys only. |
| `FOCUS_FFMPEG` | Path to ffmpeg (audio conversion). |
| `FOCUS_MAIN_APP_KEY_SHA256` | Optional: hash of the key for the server owner's own family. |
| `R2_ACCOUNT_ID`, `R2_BUCKET` | Optional nightly backup target. |

## Privacy by design

- The child's voice clip is turned into text and the audio is deleted right away.
- Families are identified by keys; the server stores only their hashes. Team notices never include a child's name.
- A parent can ask for their family's data to be deleted from the parent page (Help > Delete our data).
- Custom buddy pictures are meant to be cartoons made by the parent's own AI; please don't upload photos of real people.

If you run Focus Buddy for other families, you are responsible for your own privacy policy, consent and the laws
that apply to you (for example COPPA in the US).

## Contributing

Issues and pull requests are welcome. Please never include real keys, links or family data in an issue or a commit.
