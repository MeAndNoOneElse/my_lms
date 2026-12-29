"""Install the extension in a disposable Firefox and prove the real webRequest redirect.

Run with an explicit geckodriver binary. No Firefox user profile is reused.
"""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener
import zipfile


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--driver", type=Path, required=True)
    cli.add_argument("--firefox", default="/usr/bin/firefox")
    opts = cli.parse_args()
    root = Path(__file__).resolve().parents[2]
    base = root / ".tmp" / "tracker-webdriver"
    base.mkdir(exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix="smoke-", dir=base) as temporary:
        test = Path(temporary)
        (test / "profiles").mkdir()
        archive = test / "extension.xpi"
        with zipfile.ZipFile(archive, "w") as output:
            for source in (root / "tracker/firefox").iterdir():
                if source.is_file() and source.suffix in (".js", ".json", ".css", ".html"):
                    output.write(source, source.name)
        port = free_port()
        proxy = free_port()
        opener = build_opener(ProxyHandler({}))

        def request(path, data=None, method=None):
            answer = opener.open(Request(f"http://127.0.0.1:{port}{path}", method=method,
                                         headers={"Content-Type": "application/json"},
                                         data=json.dumps(data).encode() if data is not None else None), timeout=30)
            with answer:
                return json.load(answer)["value"]

        env = {"HOME": str(test), "PATH": "/usr/bin:/bin", "TMPDIR": str(test), "LANG": "C.UTF-8"}
        with (test / "driver.log").open("w") as log:
            with subprocess.Popen([
                str(opts.driver.resolve(strict=True)), "--host", "127.0.0.1", "--port", str(port),
                "--profile-root", str(test / "profiles"),
            ], env=env, stdout=log, stderr=log) as driver:
                session = None
                try:
                    for attempt in range(30):
                        try:
                            request("/status")
                            break
                        except URLError:
                            if driver.poll() is not None or attempt == 29:
                                raise
                            time.sleep(0.1)
                    result = request("/session", {"capabilities": {"alwaysMatch": {
                        "browserName": "firefox", "moz:firefoxOptions": {
                            "binary": opts.firefox, "args": ["-headless", "-no-remote"],
                            "prefs": {
                                "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": proxy,
                                "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": proxy,
                                "network.proxy.no_proxies_on": "localhost,127.0.0.1", "network.trr.mode": 5,
                                "network.dns.disablePrefetch": True, "datareporting.healthreport.uploadEnabled": False,
                                "toolkit.telemetry.enabled": False,
                            },
                        },
                    }}})
                    session = "/session/" + result["sessionId"]
                    addon_id = request(session + "/moz/addon/install", {"path": str(archive), "temporary": True})
                    assert addon_id == "local-activity@semester-league.invalid"
                    request(session + "/url", {"url": "https://www.youtube.com/"})
                    url = request(session + "/url")
                    assert url.startswith("moz-extension://") and "blocked=www.youtube.com" in url, url
                    print("PASS: isolated Firefox loaded extension and blocked YouTube before navigation")
                finally:
                    if session:
                        try:
                            request(session, method="DELETE")
                        except URLError:
                            pass
                    driver.terminate()
                    driver.wait(timeout=10)


if __name__ == "__main__":
    main()
