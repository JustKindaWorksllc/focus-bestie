# Release notes

## v0.1.0 - first open-source release

- Talking task buddy for kids: the child says what needs doing and by when; the buddy makes the list, counts down,
  checks in kindly (voice in, voice out) and cheers at the end.
- Parent page: live view, remind now or later, add time, end a session, saved tasks and routines, alerts when the
  child runs out of time or sounds upset (the alert says it is not an emergency service).
- 10 ready-made buddies with 4 poses each, plus "make your own buddy": a copyable prompt for the parent's own AI
  picture app and an upload for 1-4 cartoon pictures.
- Families joined by invite code with a parent consent checkbox (policy version + time saved); keys stored as hashes.
- Parent "delete our data" request, feedback, and a small team dashboard.
- Self-hosting: one Python server (FastAPI) + two web apps; any OpenAI-style chat model, Orpheus voices and Whisper
  speech-to-text (DeepInfra by default); systemd + Cloudflare-tunnel setup and optional nightly backups included.
