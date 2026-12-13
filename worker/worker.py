import os
import subprocess
import glob
from pyrogram import Client

API_ID = int(os.environ["TG_API_ID"])
API_HASH = os.environ["TG_API_HASH"]
BOT_TOKEN = os.environ["BOT_TOKEN"]
TASK_ID = os.environ["TASK_ID"]
USER_ID = os.environ["USER_ID"]
URL_HASH = os.environ["URL_HASH"]
TARGET_URL = os.environ["TARGET_URL"]
STORAGE_CHANNEL_ID = int(os.environ["STORAGE_CHANNEL_ID"])

MAX_BYTES = int(1.95 * 1024 * 1024 * 1024)  # 1.95 GB safe limit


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


def main():
    filepath = download_media(TARGET_URL)
    size = os.path.getsize(filepath)
    if size > MAX_BYTES:
        raise RuntimeError(f"Downloaded file ({size} bytes) exceeds 1.95GB Telegram limit.")

    caption = f"#TASK:{TASK_ID}:{USER_ID}:{URL_HASH}"
    app = Client("worker_bot", api_id=API_ID, api_hash=API_HASH, bot_token=BOT_TOKEN, in_memory=True)

    with app:
        if filepath.lower().endswith((".mp4", ".mov", ".mkv", ".webm")):
            app.send_video(
                chat_id=STORAGE_CHANNEL_ID,
                video=filepath,
                caption=caption,
                supports_streaming=True,
            )
        else:
            app.send_document(
                chat_id=STORAGE_CHANNEL_ID,
                document=filepath,
                caption=caption,
            )


if __name__ == "__main__":
    main()
