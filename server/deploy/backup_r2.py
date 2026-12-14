"""Nightly backup of /srv/focus/data to Cloudflare R2 (bucket focus-backups). Keeps the last 30 nights there.
Run by focus-backup.timer. Claude 2026-12-13."""
import datetime, json, os, tarfile, tempfile

DATA = os.environ.get("FOCUS_DATA_DIR", "/srv/focus/data/focus_buddy")
_cred = os.path.join(os.environ.get("FOCUS_SECRETS_DIR", "/srv/focus/secrets"), "r2.json")
if not os.path.exists(_cred):
    raise SystemExit(print("no R2 key yet (secrets/r2.json) - skipping the R2 backup; Vultr's own backups still run") or 0)
cred = json.load(open(_cred))
import boto3  # noqa: E402
s3 = boto3.client("s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                  aws_access_key_id=cred["access_key_id"], aws_secret_access_key=cred["secret_access_key"], region_name="auto")
bucket = os.environ.get("R2_BUCKET", "focus-backups")
name = "focus-data-" + datetime.datetime.now().strftime("%Y%m%d-%H%M") + ".tar.gz"
with tempfile.TemporaryDirectory() as t:
    path = os.path.join(t, name)
    with tarfile.open(path, "w:gz") as tar:
        tar.add(DATA, arcname="focus_buddy", filter=lambda m: None if "/tts/" in m.name or m.name.endswith("/tts") else m)
    s3.upload_file(path, bucket, name)
old = sorted(o["Key"] for o in s3.list_objects_v2(Bucket=bucket, Prefix="focus-data-").get("Contents", []))
for key in old[:-30]:
    s3.delete_object(Bucket=bucket, Key=key)   # backups older than 30 nights; the data itself is never touched
print("backed up", name, "-", min(len(old), 30), "kept")
