#!/usr/bin/env python3
"""Receive SmsForwarder webhooks and query unexpired verification codes."""

import base64
import binascii
import hmac
import json
import os
import re
import threading
import time
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

TTL_SECONDS = 600
MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
MAX_BODY_BYTES = 16 * 1024
PORT = 8787

LABEL = r"(?:验证码|驗證碼|校验码|动态码|verification\s+code|security\s+code|one[- ]time\s+(?:password|code)|OTP)"
DIGITS = r"(?<![0-9])([0-9]{4,8})(?![0-9])"
FULLWIDTH_DIGITS = str.maketrans("０１２３４５６７８９", "0123456789")
PATTERNS = (
    re.compile(LABEL + r'(?:\s*(?:为|為|是|is\b))?[\s:：=＝【\[(（「『“"]*' + DIGITS, re.I),
    re.compile(DIGITS + r"\s+(?:is\s+your|is\s+the)\s+" + LABEL, re.I),
)


def timestamp_iso(milliseconds):
    return datetime.fromtimestamp(milliseconds / 1000, timezone.utc).isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")


class CodeStore:
    def __init__(self):
        self.entries = deque(maxlen=5)
        self.lock = threading.Lock()

    def _prune(self, now):
        while self.entries and self.entries[0][0] <= now:
            self.entries.popleft()

    def prune(self):
        with self.lock:
            self._prune(time.monotonic())

    def add(self, sender, code, forwarded_ms):
        with self.lock:
            now = time.monotonic()
            self._prune(now)
            received_ms = time.time_ns() // 1_000_000
            entry = {
                "from": sender,
                "code": code,
                "forwarded_at": timestamp_iso(forwarded_ms),
                "received_at": timestamp_iso(received_ms),
                "expires_at": timestamp_iso(received_ms + TTL_SECONDS * 1000),
            }
            self.entries.append((now + TTL_SECONDS, entry))

    def recent(self, sender):
        with self.lock:
            self._prune(time.monotonic())
            return [entry for _, entry in reversed(self.entries)
                    if sender is None or entry["from"] == sender]


class WebhookServer(ThreadingHTTPServer):
    def __init__(self, address, webhook_secret, query_token):
        super().__init__(address, Handler)
        self.webhook_secret = webhook_secret
        self.query_auth = b"Bearer " + query_token
        self.codes = CodeStore()

    def service_actions(self):
        self.codes.prune()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, *_):
        # Do not log request paths, signatures, codes, or SMS text.
        pass

    def respond(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if status == 401 and self.path.startswith("/api/"):
            self.send_header("WWW-Authenticate", "Bearer")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/webhook/sms":
            return self.respond(404, {"error": "not_found"})
        if self.headers.get("Transfer-Encoding"):
            return self.respond(400, {"error": "invalid_body"})
        if self.headers.get_content_type() != "application/x-www-form-urlencoded":
            return self.respond(415, {"error": "expected_urlencoded_form"})

        lengths = self.headers.get_all("Content-Length", [])
        if not lengths:
            return self.respond(411, {"error": "content_length_required"})
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
            return self.respond(400, {"error": "invalid_length"})
        length = int(lengths[0])
        if length > MAX_BODY_BYTES:
            return self.respond(413, {"error": "body_too_large"})
        try:
            body = self.rfile.read(length)
            if len(body) != length:
                return self.respond(400, {"error": "incomplete_body"})
            form = parse_qs(
                body.decode("utf-8"), keep_blank_values=True,
                errors="strict", max_num_fields=16,
            )
            sender, content, timestamp, signature = (
                self.single(form, key) for key in ("from", "content", "timestamp", "sign")
            )
        except (ValueError, TimeoutError):
            return self.respond(400, {"error": "invalid_form"})

        if not self.valid_signature(timestamp, signature):
            return self.respond(401, {"error": "invalid_signature_or_timestamp"})
        if not sender.strip() or len(sender) > 128 or not content.strip():
            return self.respond(400, {"error": "invalid_sender_or_content"})

        content = content.translate(FULLWIDTH_DIGITS)
        for pattern in PATTERNS:
            match = pattern.search(content)
            if match:
                self.server.codes.add(sender, match.group(1), int(timestamp))
                return self.respond(200, {"ok": True, "stored": True})
        return self.respond(200, {"ok": True, "stored": False})

    @staticmethod
    def single(form, key):
        values = form.get(key, [""])
        if len(values) != 1:
            raise ValueError("duplicate field")
        return values[0]

    def valid_signature(self, timestamp, signature):
        if not re.fullmatch(r"[0-9]{13}", timestamp):
            return False
        if abs(time.time_ns() // 1_000_000 - int(timestamp)) >= MAX_CLOCK_SKEW_MS:
            return False
        try:
            # Form decoding may already have unescaped the Base64 signature.
            supplied = base64.b64decode(unquote(signature), validate=True)
        except (ValueError, binascii.Error):
            return False
        secret = self.server.webhook_secret
        expected = hmac.digest(secret, timestamp.encode("ascii") + b"\n" + secret, "sha256")
        return hmac.compare_digest(supplied, expected)

    def do_GET(self):
        try:
            url = urlsplit(self.path)
        except ValueError:
            return self.respond(400, {"error": "invalid_url"})
        if url.path not in ("/api/codes", "/api/codes/latest"):
            return self.respond(404, {"error": "not_found"})
        auth = self.headers.get_all("Authorization", [])
        if len(auth) != 1 or not hmac.compare_digest(
            auth[0].encode("latin-1"), self.server.query_auth
        ):
            return self.respond(401, {"error": "unauthorized"})
        try:
            query = parse_qs(url.query, keep_blank_values=True, errors="strict", max_num_fields=1)
            sender = self.single(query, "from") if "from" in query else None
            if query and (not sender or len(sender) > 128):
                raise ValueError("invalid sender filter")
        except ValueError:
            return self.respond(400, {"error": "invalid_query"})

        entries = self.server.codes.recent(sender)
        if url.path == "/api/codes":
            return self.respond(200, entries)
        if not entries:
            return self.respond(404, {"error": "no_unexpired_code"})
        return self.respond(200, entries[0])


def main():
    secret = os.environ.get("WEBHOOK_SECRET", "")
    token = os.environ.get("QUERY_TOKEN", "")
    host = os.environ.get("HOST", "127.0.0.1").strip() or "127.0.0.1"
    try:
        port = int(os.environ.get("PORT", str(PORT)))
        if not (1 <= port <= 65535):
            raise ValueError
    except ValueError:
        raise SystemExit("PORT must be an integer between 1 and 65535")
    for name, value in (("WEBHOOK_SECRET", secret), ("QUERY_TOKEN", token)):
        if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", value):
            raise SystemExit(f"{name} must contain 32–128 letters, digits, underscores or hyphens")
    if secret == token:
        raise SystemExit("Use separate values for WEBHOOK_SECRET and QUERY_TOKEN")

    with WebhookServer((host, port), secret.encode("ascii"), token.encode("ascii")) as server:
        print(f"Listening on {host}:{port}", flush=True)
        try:
            server.serve_forever(poll_interval=0.5)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
