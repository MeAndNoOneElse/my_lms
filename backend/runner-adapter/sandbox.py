"""Fixed, project-local Linux x86-64 sandbox launcher; no host OpenCode service."""
import argparse
import fcntl
import getpass
import hashlib
import json
import os
import re
import resource
import secrets
import socket as net
import shutil
import stat
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # trusted sibling, also when invoked with python -I
from relay import PATHS, relay

ROOT = HERE.parents[1]
BASE = ROOT / ".tmp" / "opencode-live"
RUNTIME = BASE / "runtime"
CONTROL = BASE / "operator"
TEST_ROOT = BASE / "test-workspaces"
WORKSPACE = TEST_ROOT / "synthetic"
BUN = "/opt/runtime/node_modules/@oven/bun-linux-x64/bin/bun"
OPERATOR = "lms-sandbox-operator"
BWRAP = "/usr/bin/bwrap"
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}
MODEL = re.compile(r"[A-Za-z0-9._-]+/[A-Za-z0-9._:/-]{1,120}")
ASSETS = ("opencode.mjs", "probe.mjs", "provider-bridge.mjs", "fixture-check.mjs")
PACKAGES = {"responses": "@opencode/ai/providers/openai-compatible/responses",
            "chat": "@opencode/ai/providers/openai-compatible",
            "messages": "@opencode/ai/providers/anthropic-compatible"}
MANIFEST = BASE / "runtime.sha256"


def directory(path):
    if path.resolve() != path:
        raise ValueError("Not a canonical test directory")
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.resolve(strict=True) != path or path.stat().st_uid != os.getuid():
        raise ValueError("Not a canonical, owned test directory")


def write_new(path, text):
    with path.open("x", encoding="utf-8") as file:
        file.write(text)


def verified_file(path):
    info = path.lstat()
    if path.resolve(strict=True) != path or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("Unexpected link or file type in the sandbox")


def digest_runtime(runtime=RUNTIME):
    digest = hashlib.sha256()
    for path in sorted(runtime.rglob("*")):
        st = path.lstat()
        digest.update(f"{path.relative_to(runtime)}\0{st.st_mode}\0{st.st_size}\0".encode())
        if path.is_symlink():
            if not path.resolve(strict=True).is_relative_to(runtime):
                raise ValueError("Runtime link escapes the pinned tree")
            digest.update(os.readlink(path).encode())
        elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
            with path.open("rb") as file:
                digest.update(hashlib.file_digest(file, "sha256").digest())
        elif not stat.S_ISDIR(st.st_mode):
            raise ValueError("Unexpected file type in pinned runtime")
    return digest.hexdigest()


@contextmanager
def exclusive():
    directory(CONTROL)
    path = CONTROL / "sandbox.lock"
    if os.path.lexists(path):
        verified_file(path)
    with path.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def prepare():
    for p in (BASE, CONTROL, TEST_ROOT, WORKSPACE, BASE / "offline-session", BASE / "live-session"):
        directory(p)
    for path, text in ((WORKSPACE / "README.md", "# Synthetic LMS fixture\nOnly edit result.txt.\n"),
                       (WORKSPACE / "result.txt", "pending\n")):
        if not path.exists() and not path.is_symlink():
            write_new(path, text)
        verified_file(path)
    npm_home = BASE / "npm-home"
    directory(npm_home)
    with exclusive(), tempfile.TemporaryDirectory(prefix="runtime-build-", dir=BASE) as temp:
        staging = Path(temp)
        for name in ("package.json", "package-lock.json", *ASSETS):
            shutil.copyfile(HERE / name, staging / name)
        subprocess.run([
            "/usr/bin/npm", "--userconfig", str(staging / "no-user-config"),
            "--globalconfig", str(staging / "no-global-config"), "--cache", str(npm_home / "cache"),
            "--registry", "https://registry.npmjs.org", "ci", "--prefer-offline", "--ignore-scripts", "--no-audit", "--no-fund",
        ], cwd=staging, env={**ENV, "HOME": str(staging)}, check=True)
        digest = digest_runtime(staging)
        if os.path.lexists(MANIFEST):
            verified_file(MANIFEST)
        if os.path.lexists(RUNTIME):
            directory(RUNTIME)
            archive = Path(tempfile.mkdtemp(prefix="previous-runtime-", dir=BASE))
            RUNTIME.rename(archive / "runtime")
        staging.rename(RUNTIME)
        MANIFEST.write_text(digest + "\n")


def limits():
    for key, bound in ((resource.RLIMIT_CPU, 480), (resource.RLIMIT_FSIZE, 32 * 1024**2),
                       (resource.RLIMIT_AS, 16 * 1024**3), (resource.RLIMIT_NOFILE, 256),
                       (resource.RLIMIT_CORE, 0)):
        _, hard = resource.getrlimit(key)
        bound = bound if hard == resource.RLIM_INFINITY else min(bound, hard)
        resource.setrlimit(key, (bound, bound))


def grant_and_socket():
    file, socket = CONTROL / "grant.json", CONTROL / "provider.sock"
    if not socket.exists():
        raise ValueError("No authorized dedicated provider socket; live launch refused")
    info = socket.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Provider socket must be owned and private (0600)")
    verified_file(file)
    item = json.loads(file.read_text())
    if (not isinstance(item, dict) or set(item) != {"route", "model"}
            or not isinstance(item["model"], str) or not MODEL.fullmatch(item["model"])
            or not isinstance(item["route"], str) or item["route"] not in PATHS):
        raise ValueError("Invalid one-shot model grant")
    conf = CONTROL / "config" / "opencode" / "opencode.json"
    verified_file(conf)
    if json.loads(conf.read_text()) != sdk_config(item["model"], item["route"]):
        raise ValueError("SDK config differs from the approved fixture")
    return item, socket, conf


def sandbox(mode, relay_path=None):
    for path in (BASE, RUNTIME, CONTROL, TEST_ROOT, WORKSPACE):
        if path.resolve(strict=True) != path:
            raise ValueError("Non-canonical sandbox directory")
    for path in (WORKSPACE / "README.md", WORKSPACE / "result.txt", *(RUNTIME / a for a in ASSETS)):
        verified_file(path)
    verified_file(MANIFEST)
    if MANIFEST.read_text().strip() != digest_runtime():
        raise ValueError("Pinned runtime has changed; prepare it again")
    if {p.name for p in WORKSPACE.iterdir()} != {"README.md", "result.txt"}:
        raise ValueError("Unexpected files in the synthetic workspace")
    exe = RUNTIME / BUN.removeprefix("/opt/runtime/")
    if not exe.is_file() or not os.access(exe, os.X_OK):
        raise ValueError("Pinned runtime missing; run prepare")
    state = BASE / ("live-session" if mode == "launch" else "offline-session")
    directory(state)
    for path in state.iterdir():
        if path.name not in {"sdk.sqlite3", "sdk.sqlite3-wal", "sdk.sqlite3-shm", "sdk.sqlite3-journal",
                             "probe-marker", "turn-started"}:
            raise ValueError("Unrecognized file in the dedicated SDK state")
        verified_file(path)
    args = [BWRAP, "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent",
            "--new-session", "--cap-drop", "ALL", "--clearenv",
            "--ro-bind", "/usr/lib", "/usr/lib", "--symlink", "usr/lib", "/lib",
            "--proc", "/proc", "--dev", "/dev", "--size", str(32 * 1024**2), "--tmpfs", "/tmp",
            "--dir", "/run", "--dir", "/home/isolated", "--dir", "/etc", "--dir", "/opt",
            "--ro-bind", str(RUNTIME), "/opt/runtime", "--bind", str(state), "/state",
            "--chdir", "/workspace", "--setenv", "HOME", "/home/isolated",
            "--setenv", "XDG_CONFIG_HOME", "/tmp/config", "--setenv", "XDG_DATA_HOME", "/tmp/data",
            "--setenv", "XDG_CACHE_HOME", "/tmp/cache", "--setenv", "XDG_STATE_HOME", "/tmp/meta",
            "--setenv", "TMPDIR", "/tmp", "--setenv", "PATH", "/nonexistent",
            "--setenv", "LANG", "C.UTF-8", "--setenv", "LMS_ISOLATED_OPENCODE", "1"]
    if Path("/usr/lib64").is_dir():
        args += ["--ro-bind", "/usr/lib64", "/usr/lib64", "--symlink", "usr/lib64", "/lib64"]
    if mode == "launch":
        _, _, config = grant_and_socket()
        args += ["--setenv", "LMS_ONE_SHOT", "1", "--dir", "/config",
                 "--ro-bind", str(CONTROL / "grant.json"), "/run/grant.json",
                 "--ro-bind", str(config), "/config/opencode.json", "--bind", str(WORKSPACE), "/workspace",
                 "--ro-bind", str(WORKSPACE / "README.md"), "/workspace/README.md"]
        if relay_path is not None:
            args += ["--ro-bind", str(relay_path), "/run/provider.sock"]
        args += ["--", BUN, "/opt/runtime/opencode.mjs", BUN, "/opt/runtime/fixture-check.mjs"]
    else:
        args += ["--dir", "/config", "--ro-bind", str(WORKSPACE), "/workspace",
                 "--", BUN, "/opt/runtime/probe.mjs"]
        if mode == "probe-resume":
            args += ["resume"]
    return args


def sdk_config(model, route):
    provider, wire_model = model.split("/", 1)
    return {"model": model, "small_model": model, "providers": {provider: {
        "package": PACKAGES[route],
        "settings": {"baseURL": "http://127.0.0.1:19170/v1", "transport": "http",
                     "encoding": "none", "apiKey": "unix-gateway-no-credential"},
        "models": {wire_model: {"capabilities": {"tools": True}}},
    }}, "policies": [{"action": "provider.use", "resource": "*", "effect": "deny"},
                      {"action": "provider.use", "resource": provider, "effect": "allow"}]}


def provision(model, route):
    if not MODEL.fullmatch(model):
        raise ValueError("Specify the exact existing approved provider/model")
    # Fixed fixture, never a user-supplied command, path or provider endpoint.
    config_dir = CONTROL / "config" / "opencode"
    directory(config_dir)
    grant = {"model": model, "route": route}
    config = sdk_config(model, route)
    policy = {"test_root": str(TEST_ROOT), "operators": [OPERATOR], "workspaces": {"synthetic": {
        "label": "Изолированный синтетический проект", "operator": OPERATOR, "path": str(WORKSPACE),
        "argv": [str(Path(sys.executable).resolve()), "-I", str(HERE / "sandbox.py"), "launch"], "models": [model],
    }}}
    for path, value in ((CONTROL / "grant.json", grant), (config_dir / "opencode.json", config),
                        (CONTROL / "allowlist.json", policy)):
        if path.exists():
            verified_file(path)
            if json.loads(path.read_text()) != value:
                raise ValueError("Existing fixture has another configuration; refusing to replace it")
        else:
            write_new(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def verify_lms_state(data):
    directory(data)
    for path in data.iterdir():
        if path.name in {"sandbox.db", "sandbox.db-wal", "sandbox.db-shm", "sandbox.db-journal",
                          "sandbox.project-runner.lock"}:
            verified_file(path)
        elif path.name == "files":
            directory(path)
            for entry in path.rglob("*"):
                if entry.is_dir() and not entry.is_symlink():
                    directory(entry)
                else:
                    verified_file(entry)
        else:
            raise ValueError("Unexpected file in separate LMS storage")


def serve(port):
    grant_and_socket()  # Refuse even to start the test LMS before a gateway is provisioned.
    sandbox("launch")
    if not 1024 <= port <= 65535:
        raise ValueError("Use a non-privileged local port")
    with net.socket() as loopback:
        loopback.bind(("127.0.0.1", port))
    python = ROOT / ".tmp" / "venv" / "bin" / "python"
    if not python.is_file():
        raise ValueError("Install LMS requirements in .tmp/venv (see README)")
    data = BASE / "lms-state"
    verify_lms_state(data)
    password = getpass.getpass("Password for the separate local LMS sandbox operator: ")
    if not 12 <= len(password) <= 64 or len(password.encode()) > 72:
        raise ValueError("The local LMS test password must be 12–64 characters (at most 72 bytes)")
    os.chdir(data)
    os.execve(str(python), [str(python), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
                             "--port", str(port), "--no-proxy-headers"], {
        **ENV, "HOME": str(data), "PYTHONPATH": str(ROOT / "backend"),
        "DATABASE_URL": "sqlite:///./sandbox.db", "FILE_STORAGE_PATH": "./files",
        "SECRET_KEY": secrets.token_urlsafe(48), "SEED_DEMO_USERS": "false",
        "SEED_ADMIN_USERNAME": OPERATOR, "SEED_ADMIN_PASSWORD": password,
        "PROJECT_RUNNER_MODE": "opencode", "PROJECT_RUNNER_CONFIG": str(CONTROL / "allowlist.json"),
    })


def reserve_checkpoint(claim, provider_id):
    try:
        write_new(claim, provider_id + "\n")
    except FileExistsError:
        verified_file(claim)
        if claim.read_text() != provider_id + "\n":
            raise ValueError("The fixture is reserved for another logical session")


def launch():
    if Path.cwd() != WORKSPACE:
        raise ValueError("Start the live fixture from the reserved LMS workspace")
    raw = sys.stdin.buffer.read(20001)
    if len(raw) > 20000:
        raise ValueError("Invalid runner request")
    payload = json.loads(raw)
    grant, upstream, _ = grant_and_socket()
    run_id = payload.get("run_id")
    if (payload.get("model") != grant["model"] or not isinstance(run_id, str)
            or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", run_id)):
        raise ValueError("Runner request does not match the authorized model and session format")
    provider_id = "ses_lms_" + run_id.replace("-", "")
    claim = CONTROL / "reserved-session"
    with exclusive():
        limits()
        if payload.get("session_id") is None:
            if os.path.lexists(CONTROL / "turn-consumed"):
                raise ValueError("The one-shot provider grant was already consumed")
            args = sandbox("launch")
            # Pause may occur before the SDK ID reaches LMS. Only the same
            # logical run may retry its offline checkpoint, still without relay.
            reserve_checkpoint(claim, provider_id)
            return subprocess.run(args, input=raw, env=ENV, check=False).returncode
        verified_file(claim)
        if payload.get("session_id") != provider_id or claim.read_text().strip() != provider_id:
            raise ValueError("Resume does not match the reserved SDK session")
        verified_file(BASE / "live-session" / "sdk.sqlite3")
        with tempfile.TemporaryDirectory(prefix="r-", dir=BASE) as folder:
            private_socket = Path(folder) / "p.sock"
            args = sandbox("launch", private_socket)
            # Host-only, not mounted in the sandbox. No retries if delivery is uncertain.
            write_new(CONTROL / "turn-consumed", provider_id + "\n")
            with relay(upstream, private_socket, grant):
                return subprocess.run(args, input=raw, env=ENV, check=False).returncode


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="mode", required=True)
    for name in ("prepare", "probe", "probe-resume", "launch", "ready"):
        sub.add_parser(name)
    p = sub.add_parser("provision")
    p.add_argument("--model", required=True)
    p.add_argument("--route", choices=("responses", "chat", "messages"), required=True)
    s = sub.add_parser("serve")
    s.add_argument("--port", type=int, default=18084)
    opts = parser.parse_args()
    os.umask(0o077)
    if opts.mode == "prepare":
        prepare()
    elif opts.mode == "provision":
        provision(opts.model, opts.route)
    elif opts.mode == "serve":
        serve(opts.port)
    elif opts.mode == "launch":
        raise SystemExit(launch())
    else:
        if opts.mode == "ready":
            grant_and_socket()
            sandbox("launch")
            print("Local runtime and socket present. Provider authorization has not been tested.")
            return
        args = sandbox(opts.mode)
        limits()
        os.execve(BWRAP, args, ENV)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Sandbox refused: {exc}")
