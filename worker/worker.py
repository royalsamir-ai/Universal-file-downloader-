import os
import subprocess
import glob
import requests
from pyrogram import Client

API_ID = int(os.environ.get("TG_API_ID") or 0)
API_HASH = os.environ.get("TG_API_HASH") or ""
BOT_TOKEN = os.environ["BOT_TOKEN"]
TASK_ID = os.environ["TASK_ID"]
USER_ID = os.environ["USER_ID"]
URL_HASH = os.environ["URL_HASH"]
TARGET_URL = os.environ["TARGET_URL"]
STORAGE_CHANNEL_ID = int(os.environ["STORAGE_CHANNEL_ID"])

BOT_API_LIMIT = 48 * 1024 * 1024  # 48 MB
MAX_BYTES = int(1.95 * 1024 * 1024 * 1024)  # 1.95 GB


def download_media(url: str, out_dir: str = "downloads") -> str:
    os.makedirs(out_dir, exist_ok=True)
    template = os.path.join(out_dir, "%(title).80s.%(ext)s")
    cmd = [
        "yt-dlp",
        "--no-playlist",
        "-f", "bv*[filesize<1950M]+ba/b[filesize<1950M]/b",
        "--merge-output-format", "mp4",
        "-o", template,
        url,
    ]
    subprocess.run(cmd, check=True)
    files = sorted(glob.glob(os.path.join(out_dir, "*")), key=os.path.getmtime, reverse=True)
    if not files:
        raise RuntimeError("yt-dlp finished but no output file was found.")
    return files[0]


def upload_via_bot_api(filepath: str, caption: str) -> None:
    is_video = filepath.lower().endswith((".mp4", ".mov", ".mkv", ".webm"))
    method = "sendVideo" if is_video else "sendDocument"
    field = "video" if is_video else "document"
    url = f"https://api.telegram.org/bot{BOT_TOKEN}/{method}"

    # Upload to Storage Channel first to get file_id
    with open(filepath, "rb") as f:
        data = {"chat_id": str(STORAGE_CHANNEL_ID), "caption": caption}
        if is_video:
            data["supports_streaming"] = "true"
        resp = requests.post(url, data=data, files={field: f}, timeout=120)

    res_json = resp.json()
    if not resp.ok or not res_json.get("ok"):
        raise RuntimeError(f"Bot API upload failed: {res_json}")

    # Forward/send directly to USER_ID using the uploaded file_id (bots don't receive own channel_post webhooks)
    if USER_ID and str(USER_ID) != "0":
        msg = res_json.get("result", {})
        file_id = (msg.get("video") or msg.get("document") or {}).get("file_id")
        if file_id:
            payload = {
                "chat_id": str(USER_ID),
                field: file_id,
                "caption": "✅ Verified! Here is your HD download:",
            }
            if is_video:
                payload["supports_streaming"] = True
            requests.post(url, json=payload, timeout=30)


def upload_via_pyrogram(filepath: str, caption: str) -> None:
    is_video = filepath.lower().endswith((".mp4", ".mov", ".mkv", ".webm"))
    app = Client("worker_bot", api_id=API_ID, api_hash=API_HASH, bot_token=BOT_TOKEN, in_memory=True)
    with app:
        if is_video:
            sent = app.send_video(
                chat_id=STORAGE_CHANNEL_ID,
                video=filepath,
                caption=caption,
                supports_streaming=True,
            )
            if USER_ID and str(USER_ID) != "0":
                app.send_video(
                    chat_id=int(USER_ID),
                    video=sent.video.file_id,
                    caption="✅ Verified! Here is your HD download:",
                    supports_streaming=True,
                )
        else:
            sent = app.send_document(
                chat_id=STORAGE_CHANNEL_ID,
                document=filepath,
                caption=caption,
            )
            if USER_ID and str(USER_ID) != "0":
                app.send_document(
                    chat_id=int(USER_ID),
                    document=sent.document.file_id,
                    caption="✅ Verified! Here is your HD download:",
                )


def main():
    filepath = download_media(TARGET_URL)
    size = os.path.getsize(filepath)
    if size > MAX_BYTES:
        raise RuntimeError(f"Downloaded file ({size} bytes) exceeds 1.95GB Telegram limit.")

    caption = f"#TASK:{TASK_ID}:{USER_ID}:{URL_HASH}"

    if size <= BOT_API_LIMIT:
        upload_via_bot_api(filepath, caption)
    else:
        upload_via_pyrogram(filepath, caption)


if __name__ == "__main__":
    main()
