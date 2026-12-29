"""Host-side, credential-free HTTP relay over private project-local Unix sockets."""
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler
import json
import socket
from socketserver import UnixStreamServer
import threading

PATHS = {"responses": "/v1/responses", "chat": "/v1/chat/completions", "messages": "/v1/messages"}
MAX_BYTES = 1024 * 1024


class UnixHTTP(HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=180)
        self.socket_path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.socket_path)


@contextmanager
def relay(outgoing, local, grant, request_budget=6):
    path = PATHS[grant["route"]]
    model = grant["model"].split("/", 1)[1]
    remaining = request_budget

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(10)
            super().setup()

        def log_message(self, *_):
            pass

        def do_POST(self):
            nonlocal remaining  # UnixStreamServer handles one request at a time.
            if self.headers.get("Transfer-Encoding"):
                self.send_error(403)
                return
            try:
                length, = self.headers.get_all("Content-Length", [])
                length = int(length)
                if not 0 < length <= MAX_BYTES:
                    raise ValueError()
                body = json.loads(self.rfile.read(length))
                if self.path != path or not isinstance(body, dict) or body.get("model") != model:
                    raise ValueError()
            except (ValueError, OSError, UnicodeError):
                self.send_error(403)
                return
            if remaining <= 0:
                self.send_error(429)
                return
            remaining -= 1
            sent = False
            upstream = UnixHTTP(outgoing)
            try:
                upstream.request("POST", path, json.dumps(body).encode(),
                                 {"Content-Type": "application/json", "Accept": "text/event-stream, application/json"})
                result = upstream.getresponse()
                media = result.getheader("Content-Type", "").split(";")[0]
                if result.status != 200 or media not in ("text/event-stream", "application/json"):
                    self.send_error(result.status if 400 <= result.status < 500 else 502)
                    return
                self.send_response(200)
                self.send_header("Content-Type", media)
                self.end_headers()
                sent = True
                while data := result.read1(16384):
                    self.wfile.write(data)
            except (HTTPException, OSError):
                if not sent:
                    self.send_error(502)
            finally:
                upstream.close()

    with UnixStreamServer(str(local), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        # The child and the relay share one lifetime. Don't wait for upstream
        # on shutdown: a paused/failed child may leave an in-flight response.
        yield
