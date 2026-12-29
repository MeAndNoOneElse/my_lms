"""The host gateway is tested with private Unix sockets, never a provider."""
import importlib.util
from http.server import BaseHTTPRequestHandler
import json
from pathlib import Path
from socketserver import UnixStreamServer
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("lms_opencode_relay", ROOT / "backend/runner-adapter/relay.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sandbox_spec = importlib.util.spec_from_file_location("lms_opencode_sandbox", ROOT / "backend/runner-adapter/sandbox.py")
sandbox = importlib.util.module_from_spec(sandbox_spec)
sandbox_spec.loader.exec_module(sandbox)


class RelayTests(unittest.TestCase):
    def test_offline_checkpoint_can_retry_only_for_its_reserved_session(self):
        base = ROOT / ".tmp"
        base.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="lms-claim-", dir=base) as name:
            claim = Path(name) / "reserved-session"
            sandbox.reserve_checkpoint(claim, "ses_same_run")
            sandbox.reserve_checkpoint(claim, "ses_same_run")
            with self.assertRaises(ValueError):
                sandbox.reserve_checkpoint(claim, "ses_another_run")
            self.assertEqual(claim.read_text(), "ses_same_run\n")

    def test_lms_rejects_linked_storage_before_database_start(self):
        base = ROOT / ".tmp"
        base.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="lms-state-", dir=base) as name:
            root = Path(name)
            protected = root / "untouched"
            protected.mkdir()
            (protected / "synthetic.sqlite").write_text("sentinel")
            for filename, ref in (("sandbox.db", protected / "synthetic.sqlite"),
                                  ("sandbox.db-wal", protected / "synthetic.sqlite"),
                                  ("files", protected)):
                state = root / filename
                state.mkdir()
                (state / filename).symlink_to(ref)
                with self.assertRaises(ValueError):
                    sandbox.verify_lms_state(state)
            self.assertEqual((protected / "synthetic.sqlite").read_text(), "sentinel")

    def test_host_boundary_only_forwards_exact_model_and_route(self):
        base = ROOT / ".tmp"
        base.mkdir(exist_ok=True)
        observed = []

        class Fixture(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                observed.append((self.path, body["model"], self.headers.get("Authorization")))
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("X-Untrusted-Fixture-Header", "not-forwarded")
                self.end_headers()
                self.wfile.write(b"data: ok\n\n")

        with tempfile.TemporaryDirectory(prefix="relay-", dir=base) as name:
            upstream = Path(name) / "up"
            local = Path(name) / "in"
            with UnixStreamServer(str(upstream), Fixture) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    with module.relay(upstream, local, {"model": "fixture/exact-model", "route": "responses"},
                                      request_budget=1):
                        def post(path, model):
                            conn = module.UnixHTTP(local)
                            try:
                                conn.request("POST", path, json.dumps({"model": model}),
                                             {"Authorization": "not-a-real-token", "Content-Type": "application/json"})
                                res = conn.getresponse()
                                return res.status, res.read(), res.getheader("X-Untrusted-Fixture-Header")
                            finally:
                                conn.close()
                        self.assertEqual(post("/v1/chat/completions", "exact-model")[0], 403)
                        self.assertEqual(post("/v1/responses?x=1", "exact-model")[0], 403)
                        self.assertEqual(post("/v1/responses", "different-model")[0], 403)
                        self.assertEqual(post("/v1/responses", "exact-model"), (200, b"data: ok\n\n", None))
                        self.assertEqual(post("/v1/responses", "exact-model")[0], 429)
                finally:
                    server.shutdown()
                    thread.join()
            self.assertEqual(observed, [("/v1/responses", "exact-model", None)])
