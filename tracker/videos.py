import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import parse_qs, urlsplit

MAX_SECONDS = 4 * 3600


def canonical_video(value):
    """Return a public canonical video URL. Never pass arbitrary URLs to the extractor."""
    if not isinstance(value, str) or len(value) > 2048:
        raise ValueError("Вставьте ссылку на конкретное видео.")
    try:
        url = urlsplit(value.strip())
        if url.scheme != "https" or url.username or url.password or url.port:
            raise ValueError()
        host = url.hostname
    except ValueError:
        raise ValueError("Нужна обычная HTTPS-ссылка на видео.") from None
    if host in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}:
        if host == "youtu.be":
            ident = url.path[1:]
        elif url.path in ("/watch", "/watch/"):
            ident = parse_qs(url.query).get("v", [""])[0]
        else:
            match = re.fullmatch(r"/(?:shorts|live)/([^/]+)/?", url.path)
            ident = match[1] if match else ""
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", ident):
            return f"https://www.youtube.com/watch?v={ident}", "youtube"
    if host in {"vk.com", "www.vk.com", "m.vk.com", "vkvideo.ru", "www.vkvideo.ru"}:
        match = re.fullmatch(r"/video(-?\d{1,20}_\d{1,20})/?", url.path)
        if match:
            return f"https://vkvideo.ru/video{match[1]}", "vk"
        if host in {"vk.com", "www.vk.com", "m.vk.com"}:
            match = re.search(r"(?:^|/)video(-?\d{1,20}_\d{1,20})(?:$|[/?])",
                              parse_qs(url.query).get("z", [""])[0])
            if match:
                return f"https://vkvideo.ru/video{match[1]}", "vk"
    if host in {"tiktok.com", "www.tiktok.com", "m.tiktok.com"}:
        match = re.fullmatch(r"/(@[A-Za-z0-9._]{1,40}/video/\d{8,28})/?", url.path)
        if match:
            return f"https://www.tiktok.com/{match[1]}", "TikTok"
    raise ValueError("Поддерживаются прямые ссылки на YouTube, VK Видео и TikTok. Короткие ссылки VK/TikTok раскройте вручную.")


def resolve_duration(value, storage, *, extractor="/usr/bin/yt-dlp"):
    url, kind = canonical_video(value)
    if not Path(extractor).is_file():
        raise ValueError("yt-dlp не установлен. Укажите длительность вручную.")
    try:
        result = subprocess.run([
            extractor, "--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-cookies", "--no-cookies-from-browser",
            "--no-playlist", "--skip-download", "--no-check-formats", "--retries", "0",
            "--extractor-retries", "0", "--socket-timeout", "7", "--use-extractors", kind,
            "--print", "%(duration)j", "--", url,
        ], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"PATH": "/usr/bin:/bin", "HOME": str(storage), "LANG": "C.UTF-8"},
            cwd=storage, timeout=20, check=True)
        duration = json.loads(result.stdout)
        if type(duration) not in (int, float) or not 1 <= duration <= MAX_SECONDS:
            raise ValueError()
    except (OSError, subprocess.SubprocessError, ValueError):
        raise ValueError("Сайт не вернул длительность (стрим, закрытое видео или нужен вход). Укажите минуты вручную.") from None
    return url, int(duration + 0.999)
