import os
import time
import glob
import subprocess
import requests
import yt_dlp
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
STATUS_MSG_ID = int(os.environ.get("STATUS_MSG_ID") or 0)
URL_HASH = os.environ["URL_HASH"]
TARGET_URL = os.environ["TARGET_URL"]
STORAGE_CHANNEL_ID = int(os.environ["STORAGE_CHANNEL_ID"])

BOT_API_LIMIT = 48 * 1024 * 1024  # 48 MB
MAX_BYTES = int(1.95 * 1024 * 1024 * 1024)  # 1.95 GB

_last_edit_ts = 0.0
_last_text = ""


def make_bar(pct: int) -> str:
    filled = max(0, min(10, round(pct / 10)))
    return "[" + ("█" * filled) + ("░" * (10 - filled)) + "]"


def update_progress(text: str, force: bool = False) -> None:
    global _last_edit_ts, _last_text
    if not USER_ID or str(USER_ID) == "0" or not STATUS_MSG_ID:
        return
    now = time.time()
    if not force and (now - _last_edit_ts < 1.5 or text == _last_text):
        return
    _last_edit_ts = now
    _last_text = text
    try:
        requests.post(
            f"https://api.telegram.org/bot{BOT_TOKEN}/editMessageText",
            json={
                "chat_id": str(USER_ID),
                "message_id": STATUS_MSG_ID,
                "text": text,
                "parse_mode": "HTML",
            },
            timeout=8,
        )
    except Exception:
        pass


def download_media(url: str, out_dir: str = "downloads") -> str:
    os.makedirs(out_dir, exist_ok=True)
    for old in glob.glob(os.path.join(out_dir, "*")):
        try:
            os.remove(old)
        except OSError:
            pass

    update_progress(f"⚡ Fetching HD Stream... 25% 💚\n{make_bar(25)}", force=True)

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    template = os.path.join(out_dir, "%(title).80s.%(ext)s")

    def on_progress(d):
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            if total > 0:
                raw_pct = downloaded / total
                overall_pct = int(30 + raw_pct * 55)  # 30% -> 85%
                update_progress(f"📥 Downloading HD Video... {overall_pct}% 💚\n{make_bar(overall_pct)}")
        elif d.get("status") == "finished":
            update_progress(f"🎬 Merging Video &amp; Audio... 90% 💚\n{make_bar(90)}", force=True)

    ydl_opts = {
        "noplaylist": True,
        "ffmpeg_location": ffmpeg_exe,
        "format": "bv*[ext=mp4][filesize<1950M]+ba[ext=m4a]/b[ext=mp4][filesize<1950M]/bv*[filesize<1950M]+ba/b",
        "merge_output_format": "mp4",
        "outtmpl": template,
        "progress_hooks": [on_progress],
        "postprocessors": [{"key": "FFmpegVideoRemuxer", "preferedformat": "mp4"}],
        "js_runtimes": {"node": {}},
        "remote_components": ["ejs:github"],
        "quiet": True,
        "no_warnings": True,
    }

    cookies_path = None
    if YT_COOKIES.strip():
        cookies_path = os.path.abspath("yt_cookies.txt")
        with open(cookies_path, "w", encoding="utf-8") as cf:
            cf.write(YT_COOKIES)
        ydl_opts["cookiefile"] = cookies_path

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([url])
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

    filepath = files[0]
    # Guarantee <2GB video is .mp4 container
    if not filepath.lower().endswith(".mp4") and filepath.lower().endswith((".webm", ".mkv", ".mov")):
        mp4_path = os.path.splitext(filepath)[0] + ".mp4"
        subprocess.run([ffmpeg_exe, "-y", "-i", filepath, "-c", "copy", mp4_path], check=False)
        if os.path.exists(mp4_path) and os.path.getsize(mp4_path) > 0:
            filepath = mp4_path

    return filepath


def upload_via_bot_api(filepath: str, caption: str) -> None:
    is_video = filepath.lower().endswith((".mp4", ".mov", ".mkv", ".webm"))
    method = "sendVideo" if is_video else "sendDocument"
    field = "video" if is_video else "document"
    url = f"https://api.telegram.org/bot{BOT_TOKEN}/{method}"

    with open(filepath, "rb") as f:
        data = {"chat_id": str(STORAGE_CHANNEL_ID), "caption": caption}
        if is_video:
            data["supports_streaming"] = "true"
        resp = requests.post(url, data=data, files={field: f}, timeout=120)

    res_json = resp.json()
    if not resp.ok or not res_json.get("ok"):
        raise RuntimeError(f"Bot API upload failed: {res_json}")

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

    update_progress(f"🚀 Sending to your Chat... 98% 💚\n{make_bar(98)}", force=True)

    if size <= BOT_API_LIMIT:
        upload_via_bot_api(filepath, caption)
        update_progress("✅ Delivered! Enjoy your HD Video 💚✨", force=True)
        return

    if size <= MAX_BYTES:
        try:
            upload_via_pyrogram(filepath, caption)
            update_progress("✅ Delivered! Enjoy your HD Video 💚✨", force=True)
            return
        except Exception as e:
            print(f"Pyrogram upload failed ({e}), falling back to DevUploads...")

    dl_url = upload_via_devuploads(filepath)
    notify_user_link(dl_url, size_mb)
    update_progress("✅ Cloud Link Ready! 💚✨", force=True)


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
                if STATUS_MSG_ID:
                    update_progress(text, force=True)
                else:
                    requests.post(
                        f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage",
                        json={"chat_id": str(USER_ID), "text": text},
                        timeout=15,
                    )
            except Exception:
                pass
        raise
