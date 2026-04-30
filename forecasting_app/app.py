from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from .database import Database
from .errors import AppError
from .services import ForecastingService


class ForecastingApp:
    def __init__(self, db_path: str):
        self.database = Database(db_path)
        self.database.initialize()
        self.service = ForecastingService(self.database)

    def reset(self) -> None:
        self.database.reset()


def create_server(db_path: str, host: str = "127.0.0.1", port: int = 3000):
    app = ForecastingApp(db_path)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            try:
                payload, status = handle_request("GET", self.path, None, self.headers, app)
                self._send_json(status, payload)
            except AppError as error:
                self._send_json(error.status_code, {"message": error.message, "details": error.details})
            except Exception:
                self._send_json(500, {"message": "Internal server error"})

        def do_POST(self):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length > 0 else b"{}"
                body = json.loads(raw.decode("utf-8"))
                payload, status = handle_request("POST", self.path, body, self.headers, app)
                self._send_json(status, payload)
            except json.JSONDecodeError:
                self._send_json(400, {"message": "Invalid JSON body"})
            except AppError as error:
                self._send_json(error.status_code, {"message": error.message, "details": error.details})
            except Exception:
                self._send_json(500, {"message": "Internal server error"})

        def log_message(self, _format, *_args):
            return

        def _send_json(self, status: int, payload):
            encoded = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

    server = ThreadingHTTPServer((host, port), Handler)
    return app, server


def handle_request(method, path, body, headers, app: ForecastingApp):
    parsed = urlparse(path)
    segments = [segment for segment in parsed.path.split("/") if segment]

    if method == "GET" and parsed.path == "/health":
        return {"ok": True}, 200

    if method == "GET" and parsed.path == "/api/users":
        return {"users": app.service.list_users()}, 200

    if method == "POST" and len(segments) == 4 and segments[:2] == ["api", "users"] and segments[3] == "deposit":
        user_id = _parse_positive_int(segments[2], "user id")
        amount = _get_positive_int(body, "amount")
        key = headers.get("Idempotency-Key", "").strip()
        return app.service.deposit(user_id, amount, key), 200

    if method == "POST" and segments == ["api", "bets"]:
        user_id = _get_positive_int(body, "userId")
        amount = _get_positive_int(body, "amount")
        game_id = str(body.get("gameId", "")).strip()
        key = headers.get("Idempotency-Key", "").strip()
        return app.service.place_bet(user_id, game_id, amount, key), 201

    if method == "POST" and len(segments) == 4 and segments[:2] == ["api", "bets"] and segments[3] == "settle":
        bet_id = _parse_positive_int(segments[2], "bet id")
        result = body.get("result")
        if not isinstance(result, str):
            raise AppError(400, "result must be WIN or LOSE")
        return app.service.settle_bet(bet_id, result), 200

    if method == "POST" and len(segments) == 4 and segments[:2] == ["api", "bets"] and segments[3] == "cancel":
        bet_id = _parse_positive_int(segments[2], "bet id")
        return app.service.cancel_bet(bet_id), 200

    if method == "GET" and parsed.path == "/api/admin/reconcile":
        query = parse_qs(parsed.query)
        user_id = _parse_positive_int(query.get("userId", [None])[0], "userId")
        return app.service.reconcile(user_id), 200

    raise AppError(404, "Route not found")


def _parse_positive_int(value, field_name: str) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        raise AppError(400, f"{field_name} must be a positive integer")
    if parsed <= 0:
        raise AppError(400, f"{field_name} must be a positive integer")
    return parsed


def _get_positive_int(body, field_name: str) -> int:
    value = body.get(field_name)
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        raise AppError(400, f"{field_name} must be a positive integer")
    if parsed <= 0:
        raise AppError(400, f"{field_name} must be a positive integer")
    return parsed
