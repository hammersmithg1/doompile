"""Broker one ephemeral container per server-generated subscription UUID.

The application has only an RPC socket. It cannot provide an image, command,
mount, environment variable or executable. Each worker sees a credential
socket scoped to that single subscription, never the system vault or Docker.
"""
import contextlib
import json
import os
from pathlib import Path
import re
import select
import socket
import socketserver
import subprocess
import sys
import threading
import time

ID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\Z")
METHODS = {"login", "authorize", "forget", "run", "service", "quota", "status", "refresh"}
IDLE = 20 * 60


def docker(*args):
    return subprocess.check_output(
        ["/usr/bin/docker", *args], stderr=subprocess.DEVNULL,
        text=True, timeout=18,
    ).strip()


def app_image(stage):
    app = docker("ps", "--filter", "label=com.docker.compose.project=doompile-" + stage,
                 "--filter", "label=com.docker.compose.service=app", "--format", "{{.ID}}")
    if not re.fullmatch(r"[a-f0-9]{12,64}", app):
        raise ValueError()
    image = docker("inspect", "-f", "{{.Image}}", app)
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image):
        raise ValueError()
    return image


def open_socket(path, timeout=32):
    conn = socket.socket(socket.AF_UNIX)
    conn.settimeout(timeout)
    try:
        conn.connect(str(path))
    except BaseException:
        conn.close()
        raise
    return conn


def request(line):
    data = json.loads(line)
    ident, provider = data["id"], data["provider"]
    if (not ID.fullmatch(ident) or provider not in ("codex", "claude")
            or data["method"] not in METHODS):
        raise ValueError()
    return ident, provider, data["method"]


def vault_request(line, ident, provider):
    data = json.loads(line)
    if data["id"] != ident or data["provider"] != provider or data["action"] not in ("save", "get", "forget"):
        raise ValueError()
    # Reserialize a single validated record. No stream forwarding to the vault.
    return json.dumps(data).encode() + b"\n"


class Credential(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            self.request.settimeout(10)
            line = vault_request(self.rfile.readline(98304), self.server.ident, self.server.provider)
            with open_socket(self.server.vault) as conn:
                conn.sendall(line)
                with conn.makefile("rb") as stream:
                    self.wfile.write(stream.readline(98304))
        except Exception:
            self.wfile.write(b'{"ok":false}\n')


class Worker:
    def __init__(self, stage, ident, provider, image):
        self.provider = provider
        self.image = image
        self.refs = 0
        self.used = time.monotonic()
        self.login_until = 0
        self.closed = False
        self.root = Path("/run/doompile-workers-" + stage, ident)
        self.root.mkdir(mode=0o700, exist_ok=True)
        self.name = "doompile-cli-" + stage + "-" + ident
        self.socket = self.root / "agent.sock"
        self.vault = self.root / "vault.sock"
        self.socket.unlink(missing_ok=True)
        self.vault.unlink(missing_ok=True)
        self.broker = socketserver.UnixStreamServer(str(self.vault), Credential)
        self.broker.ident, self.broker.provider = ident, provider
        self.broker.vault = "/run/doompile-vault-" + stage + "/vault.sock"
        os.chown(self.vault, 1000, 1000)
        os.chmod(self.vault, 0o600)
        os.chown(self.root, 1000, 1000)
        threading.Thread(target=self.broker.serve_forever, daemon=True).start()
        try:
            docker("run", "-d", "--rm", "--pull=never", "--init", "--read-only", "--user", "1000:1000",
                   "--name", self.name, "--label", "doompile.private-cli=" + stage,
                   "--memory", "640m", "--cpus", "1", "--pids-limit", "160", "--cap-drop", "ALL",
                   "--security-opt", "no-new-privileges", "--log-driver", "none",
                   "--tmpfs", "/tmp:uid=1000,gid=1000,mode=0700,size=192m,nosuid,nodev",
                   "--tmpfs", "/data:uid=1000,gid=1000,mode=0700,size=1m,nosuid,nodev,noexec",
                   "--mount", "type=bind,src=" + str(self.root) + ",dst=/run/doompile",
                   "--no-healthcheck", "-w", "/opt/agent", "-e", "DOOMPILE_SUBSCRIPTION=" + ident,
                   "-e", "DOOMPILE_SUBSCRIPTION_PROVIDER=" + provider,
                   "-e", "DOOMPILE_AGENT_VAULT=/run/doompile/vault.sock", image, "node", "bridge.mjs")
            for _ in range(120):
                if self.socket.is_socket():
                    return
                time.sleep(0.1)
            raise TimeoutError()
        except BaseException:
            self.close()
            raise

    def close(self):
        self.closed = True
        self.broker.shutdown()
        self.broker.server_close()
        with contextlib.suppress(subprocess.CalledProcessError):
            docker("rm", "-f", self.name)
        self.socket.unlink(missing_ok=True)
        self.vault.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            self.root.rmdir()


class Pool:
    def __init__(self, stage):
        self.stage = stage
        self.slots = {}
        self.lock = threading.Lock()
        # Handle a daemon restart while the Docker daemon remained active.
        for name in docker("ps", "--filter", "label=doompile.private-cli=" + stage, "--format", "{{.Names}}").splitlines():
            prefix = "doompile-cli-" + stage + "-"
            if name.startswith(prefix) and ID.fullmatch(name[len(prefix):]):
                docker("rm", "-f", name)

    def expire(self):
        while True:
            time.sleep(45)
            with self.lock:
                for ident, slot in list(self.slots.items()):
                    if not slot.refs and (slot.closed or time.monotonic() - slot.used > IDLE):
                        self.slots.pop(ident).close()

    @contextlib.contextmanager
    def connect(self, ident, provider, method):
        with self.lock:
            image = app_image(self.stage)
            slot = self.slots.get(ident)
            if slot and provider != slot.provider:
                raise ValueError()
            if slot and not slot.refs and (slot.closed or image != slot.image):
                self.slots.pop(ident).close()
                slot = None
            if not slot:
                if len(self.slots) >= 8:
                    free = [(s.used, key) for key, s in self.slots.items() if not s.refs and time.monotonic() >= s.login_until]
                    if not free:
                        raise BlockingIOError()
                    self.slots.pop(min(free)[1]).close()
                slot = self.slots[ident] = Worker(self.stage, ident, provider, image)
            if slot.closed:
                raise BlockingIOError()
            if method == "login":
                slot.login_until = time.monotonic() + 15 * 60
            slot.refs += 1
        try:
            with open_socket(slot.socket, 680) as connection:
                yield connection
        except (ConnectionRefusedError, FileNotFoundError):
            slot.closed = True
            raise
        finally:
            with self.lock:
                slot.used = time.monotonic()
                slot.refs -= 1
                if method == "forget":
                    slot.closed = True
                if not slot.refs and slot.closed:
                    self.slots.pop(ident).close()


class Job(socketserver.BaseRequestHandler):
    def handle(self):
        client = self.request
        try:
            client.settimeout(10)
            block = bytearray()
            while b"\n" not in block:
                part = client.recv(65536)
                if not part or len(block) + len(part) > 1024 * 1024:
                    return
                block.extend(part)
            ident, provider, method = request(block)
            with self.server.pool.connect(ident, provider, method) as conn:
                conn.sendall(block)
                client.settimeout(680)
                while True:
                    readable, _, _ = select.select([client, conn], [], [], 680)
                    if not readable:
                        return
                    for src in readable:
                        data = src.recv(65536)
                        if not data:
                            return
                        (client if src is conn else conn).sendall(data)
        except Exception as error:
            with contextlib.suppress(OSError):
                client.sendall(b'{"error":"busy"}\n' if isinstance(error, BlockingIOError) else b'{"error":"unavailable"}\n')


def serve(stage):
    if stage not in ("staging", "prod"):
        raise ValueError()
    os.umask(0o077)
    pool = Pool(stage)
    directory = Path("/run/doompile-pool-" + stage)
    path = directory / "pool.sock"
    path.unlink(missing_ok=True)
    with socketserver.ThreadingUnixStreamServer(str(path), Job) as server:
        server.daemon_threads = True
        server.pool = pool
        os.chown(directory, 0, 1000)
        os.chmod(directory, 0o710)
        os.chown(path, 0, 1000)
        os.chmod(path, 0o660)
        threading.Thread(target=pool.expire, daemon=True).start()
        server.serve_forever()


if __name__ == "__main__":
    serve(sys.argv[1])
