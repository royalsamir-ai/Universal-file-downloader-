import os
import subprocess
import glob
import requests
import imageio_ffmpeg
from pyrogram import Client

API_ID = int(os.environ.get("TG_API_ID") or 0)
API_HASH = os.environ.get("TG_API_HASH") or ""
BOT_TOKEN = os.environ["BOT_TOKEN"]
DEVUPLOADS_API_KEY = os.environ.get("DEVUPLOADS_API_KEY") or ""
YT_COOKIES = os.environ.get("YT_COOKIES") or ""
TUTORIAL_URL = os.environ.get("TUTORIAL_URL") or ""
TASK_ID = os.environ["TASK_ID"]
USER_ID = os.environ["USER_ID"]
URL_HASH = os.environ["URL_HASH"]
TARGET_URL = os.environ["TARGET_URL"]
STORAGE_CHANNEL_ID = int(os.environ["STORAGE_CHANNEL_ID"])

BOT_API_LIMIT = 48 * 1024 * 1024  # 48 MB
MAX_BYTES = int(1.95 * 1024 * 1024 * 1024)  # 1.95 GB


def download_media(url: str, out_dir: str = "downloads") -> str:
    os.makedirs(out_dir, exist_ok=True)
    # Clean any leftover files in out_dir
    for old in glob.glob(os.path.join(out_dir, "*")):
        try:
            os.remove(old)
        except OSError:
            pass

    template = os.path.join(out_dir, "%(title).80s.%(ext)s")
    cmd = [
        "yt-dlp",
        "--no-playlist",
        "--ffmpeg-location", imageio_ffmpeg.get_ffmpeg_exe(),
        "--js-runtimes", "node",
        "--remote-components", "ejs:github",
        "-f", "bv*[ext=mp4][filesize<1950M]+ba[ext=m4a]/b[ext=mp4][filesize<1950M]/bv*[filesize<1950M]+ba/b",
        "--merge-output-format", "mp4",
        "--remux-video", "mp4",
        "-o", template,
    ]
    cookies_path = None
    if YT_COOKIES.strip():
        # Write cookies outside out_dir so it is NEVER picked up as a downloaded file
        cookies_path = os.path.abspath("yt_cookies.txt")
        with open(cookies_path, "w", encoding="utf-8") as cf:
            cf.write(YT_COOKIES)
        cmd.extend(["--cookies", cookies_path])
    cmd.append(url)
    try:
        subprocess.run(cmd, check=True)
    finally:
        if cookies_path and os.path.exists(cookies_path):
            try:
                os.remove(cookies_path)
            except OSError:
                pass

    files = [
        f for f in sorted(glob.glob(os.path.join(out_dir, "*")), key=os.path.getmtime, reverse=True)
        if os.path.isfile(f) and not f.endswith((".txt", ".part", ".ytdl", ".tmp"))
    ]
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


def upload_via_devuploads(filepath: str) -> str:
    if not DEVUPLOADS_API_KEY:
        raise RuntimeError("DEVUPLOADS_API_KEY not configured for >48MB fallback.")
    srv_resp = requests.get(
        f"https://devuploads.com/api/upload/server?key={DEVUPLOADS_API_KEY}",
        timeout=30,
    ).json()
    upload_url = srv_resp.get("result")
    sess_id = srv_resp.get("sess_id")
    if srv_resp.get("status") != 200 or not upload_url:
        raise RuntimeError(f"DevUploads server fetch failed: {srv_resp}")

    with open(filepath, "rb") as f:
        up_resp = requests.post(
            upload_url,
            data={"sess_id": sess_id, "utype": "prem"},
            files={"file": f},
            timeout=600,
        ).json()

    if isinstance(up_resp, list) and up_resp and up_resp[0].get("file_code"):
        return f"https://devuploads.com/{up_resp[0]['file_code']}"
    raise RuntimeError(f"DevUploads upload failed: {up_resp}")


def notify_user_link(download_url: str, size_mb: float) -> None:
    if not USER_ID or str(USER_ID) == "0":
        return
    tutorial_btn = (
        {"text": "How to Download 🤨", "url": TUTORIAL_URL}
        if TUTORIAL_URL.startswith("http")
        else {"text": "How to Download 🤨", "callback_data": "how_to_download"}
    )
    requests.post(
        f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage",
        json={
            "chat_id": str(USER_ID),
            "text": f"☁️ <b>Your HD File is Ready!</b> (~{size_mb:.1f} MB)\n\nTap below to download:",
            "parse_mode": "HTML",
            "reply_markup": {
                "inline_keyboard": [
                    [{"text": "Click Here to Download 💚", "url": download_url}],
                    [tutorial_btn],
                ]
            },
        },
        timeout=30,
    )


def main():
    filepath = download_media(TARGET_URL)
    size = os.path.getsize(filepath)
    size_mb = size / (1024 * 1024)
    caption = f"#TASK:{TASK_ID}:{USER_ID}:{URL_HASH}"

    if size <= BOT_API_LIMIT:
        upload_via_bot_api(filepath, caption)
        return

    if size <= MAX_BYTES:
        try:
            upload_via_pyrogram(filepath, caption)
            return
        except Exception as e:
            print(f"Pyrogram upload failed ({e}), falling back to DevUploads...")

    dl_url = upload_via_devuploads(filepath)
    notify_user_link(dl_url, size_mb)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        if USER_ID and str(USER_ID) != "0":
            msg = str(exc)
            if "Sign in to confirm" in msg or "CalledProcessError" in type(exc).__name__:
                text = "❌ Cloud server could not download this link (YouTube/site blocked datacenter IP without cookies)."
            else:
                text = f"❌ Cloud download failed: {msg[:180]}"
            try:
                requests.post(
                    f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage",
                    json={"chat_id": str(USER_ID), "text": text},
                    timeout=15,
                )
            except Exception:
                pass
        raise
