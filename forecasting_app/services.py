from __future__ import annotations

import hashlib
import json
from typing import Any

from .database import Database
from .errors import AppError


WIN_MULTIPLIER = 2


def _hash_payload(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class ForecastingService:
    def __init__(self, database: Database):
        self.database = database

    def deposit(self, user_id: int, amount: int, idempotency_key: str) -> dict[str, Any]:
        if amount <= 0 or int(amount) != amount:
            raise AppError(400, "Deposit amount must be a positive integer")
        if not idempotency_key:
            raise AppError(400, "Idempotency-Key header is required")

        payload = {"userId": user_id, "amount": amount}
        scope = f"deposit:user:{user_id}"

        with self.database.transaction() as conn:
            replayed = self._acquire_idempotency(conn, scope, idempotency_key, payload)
            if replayed is not None:
                return replayed

            user = conn.execute(
                "SELECT id, balance FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if user is None:
                raise AppError(404, f"User {user_id} not found")

            cursor = conn.execute(
                """
                INSERT INTO ledger_entries (user_id, type, amount)
                VALUES (?, 'DEPOSIT', ?)
                """,
                (user_id, amount),
            )
            conn.execute(
                "UPDATE users SET balance = balance + ? WHERE id = ?",
                (amount, user_id),
            )

            updated = conn.execute(
                "SELECT id, balance FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            response = {
                "userId": updated["id"],
                "balance": updated["balance"],
                "ledgerEntryId": cursor.lastrowid,
            }
            self._complete_idempotency(conn, scope, idempotency_key, 200, response)
            return response

    def place_bet(
        self,
        user_id: int,
        game_id: str,
        amount: int,
        idempotency_key: str,
    ) -> dict[str, Any]:
        if amount <= 0 or int(amount) != amount:
            raise AppError(400, "Bet amount must be a positive integer")
        if not game_id:
            raise AppError(400, "gameId is required")
        if not idempotency_key:
            raise AppError(400, "Idempotency-Key header is required")

        payload = {"userId": user_id, "gameId": game_id, "amount": amount}

        with self.database.transaction() as conn:
            replayed = self._acquire_idempotency(conn, "bet", idempotency_key, payload)
            if replayed is not None:
                return replayed

            user = conn.execute(
                "SELECT id, balance FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if user is None:
                raise AppError(404, f"User {user_id} not found")
            if user["balance"] < amount:
                raise AppError(409, "Insufficient balance")

            bet = conn.execute(
                """
                INSERT INTO bets (user_id, game_id, amount, status)
                VALUES (?, ?, ?, 'PLACED')
                """,
                (user_id, game_id, amount),
            )
            bet_id = bet.lastrowid
            conn.execute(
                """
                INSERT INTO ledger_entries (user_id, bet_id, type, amount)
                VALUES (?, ?, 'BET_DEBIT', ?)
                """,
                (user_id, bet_id, -amount),
            )
            conn.execute(
                "UPDATE users SET balance = balance - ? WHERE id = ?",
                (amount, user_id),
            )

            updated = conn.execute(
                "SELECT balance FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            response = {
                "betId": bet_id,
                "userId": user_id,
                "status": "PLACED",
                "balance": updated["balance"],
            }
            self._complete_idempotency(conn, "bet", idempotency_key, 201, response)
            return response

    def settle_bet(self, bet_id: int, result: str) -> dict[str, Any]:
        if result not in {"WIN", "LOSE"}:
            raise AppError(400, "result must be WIN or LOSE")

        with self.database.transaction() as conn:
            bet = conn.execute(
                """
                SELECT id, user_id, amount, status
                FROM bets
                WHERE id = ?
                """,
                (bet_id,),
            ).fetchone()
            if bet is None:
                raise AppError(404, f"Bet {bet_id} not found")
            if bet["status"] != "PLACED":
                raise AppError(409, f"Bet {bet_id} is already {bet['status']}")

            if result == "WIN":
                payout = bet["amount"] * WIN_MULTIPLIER
                conn.execute(
                    """
                    INSERT INTO ledger_entries (user_id, bet_id, type, amount)
                    VALUES (?, ?, 'BET_CREDIT', ?)
                    """,
                    (bet["user_id"], bet_id, payout),
                )
                conn.execute(
                    "UPDATE users SET balance = balance + ? WHERE id = ?",
                    (payout, bet["user_id"]),
                )

            conn.execute(
                """
                UPDATE bets
                SET status = 'SETTLED', settled_result = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (result, bet_id),
            )
            user = conn.execute(
                "SELECT balance FROM users WHERE id = ?",
                (bet["user_id"],),
            ).fetchone()
            return {
                "betId": bet_id,
                "status": "SETTLED",
                "result": result,
                "balance": user["balance"],
            }

    def cancel_bet(self, bet_id: int) -> dict[str, Any]:
        with self.database.transaction() as conn:
            bet = conn.execute(
                "SELECT id, user_id, amount, status FROM bets WHERE id = ?",
                (bet_id,),
            ).fetchone()
            if bet is None:
                raise AppError(404, f"Bet {bet_id} not found")
            if bet["status"] != "PLACED":
                raise AppError(409, f"Bet {bet_id} is already {bet['status']}")

            conn.execute(
                """
                INSERT INTO ledger_entries (user_id, bet_id, type, amount)
                VALUES (?, ?, 'BET_REFUND', ?)
                """,
                (bet["user_id"], bet_id, bet["amount"]),
            )
            conn.execute(
                "UPDATE users SET balance = balance + ? WHERE id = ?",
                (bet["amount"], bet["user_id"]),
            )
            conn.execute(
                """
                UPDATE bets
                SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (bet_id,),
            )
            user = conn.execute(
                "SELECT balance FROM users WHERE id = ?",
                (bet["user_id"],),
            ).fetchone()
            return {
                "betId": bet_id,
                "status": "CANCELLED",
                "balance": user["balance"],
            }

    def reconcile(self, user_id: int) -> dict[str, Any]:
        with self.database.connect() as conn:
            user = conn.execute(
                "SELECT id, balance FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if user is None:
                raise AppError(404, f"User {user_id} not found")

            computed_balance = conn.execute(
                "SELECT COALESCE(SUM(amount), 0) AS balance FROM ledger_entries WHERE user_id = ?",
                (user_id,),
            ).fetchone()["balance"]
            bets = conn.execute(
                """
                SELECT id, amount, status, settled_result
                FROM bets
                WHERE user_id = ?
                ORDER BY id ASC
                """,
                (user_id,),
            ).fetchall()
            status_counts = {
                "placed": sum(1 for bet in bets if bet["status"] == "PLACED"),
                "settled": sum(1 for bet in bets if bet["status"] == "SETTLED"),
                "cancelled": sum(1 for bet in bets if bet["status"] == "CANCELLED"),
            }

            anomalies = []
            for bet in bets:
                ledger = conn.execute(
                    """
                    SELECT type, amount
                    FROM ledger_entries
                    WHERE bet_id = ?
                    """,
                    (bet["id"],),
                ).fetchall()
                debit_count = sum(
                    1
                    for entry in ledger
                    if entry["type"] == "BET_DEBIT" and entry["amount"] == -bet["amount"]
                )
                refund_count = sum(
                    1
                    for entry in ledger
                    if entry["type"] == "BET_REFUND" and entry["amount"] == bet["amount"]
                )
                win_credit_count = sum(
                    1
                    for entry in ledger
                    if entry["type"] == "BET_CREDIT"
                    and entry["amount"] == bet["amount"] * WIN_MULTIPLIER
                )

                if debit_count != 1:
                    anomalies.append(
                        {
                            "betId": bet["id"],
                            "type": "MISSING_OR_DUPLICATE_DEBIT",
                            "message": f"Expected 1 BET_DEBIT, found {debit_count}",
                        }
                    )
                if bet["status"] == "CANCELLED" and refund_count != 1:
                    anomalies.append(
                        {
                            "betId": bet["id"],
                            "type": "MISSING_REFUND" if refund_count == 0 else "DUPLICATE_REFUND",
                            "message": f"Cancelled bet should have exactly 1 refund, found {refund_count}",
                        }
                    )
                if bet["status"] == "SETTLED" and bet["settled_result"] == "WIN" and win_credit_count != 1:
                    anomalies.append(
                        {
                            "betId": bet["id"],
                            "type": "MISSING_WIN_CREDIT" if win_credit_count == 0 else "DUPLICATE_SETTLEMENT",
                            "message": f"Winning bet should have exactly 1 credit, found {win_credit_count}",
                        }
                    )
                if bet["status"] == "SETTLED" and bet["settled_result"] == "LOSE" and win_credit_count != 0:
                    anomalies.append(
                        {
                            "betId": bet["id"],
                            "type": "INVALID_LOSE_CREDIT",
                            "message": f"Losing bet should not have credit entries, found {win_credit_count}",
                        }
                    )

            ledger_count = conn.execute(
                "SELECT COUNT(*) AS count FROM ledger_entries WHERE user_id = ?",
                (user_id,),
            ).fetchone()["count"]

            return {
                "userId": user_id,
                "recordedBalance": user["balance"],
                "computedBalance": computed_balance,
                "balanceMatches": user["balance"] == computed_balance,
                "betStatusCounts": status_counts,
                "ledgerEntryCount": ledger_count,
                "anomalies": anomalies,
            }

    def list_users(self) -> list[dict[str, Any]]:
        with self.database.connect() as conn:
            rows = conn.execute(
                "SELECT id, username, balance, created_at FROM users ORDER BY id ASC"
            ).fetchall()
            return [
                {
                    "id": row["id"],
                    "username": row["username"],
                    "balance": row["balance"],
                    "createdAt": row["created_at"],
                }
                for row in rows
            ]

    def _acquire_idempotency(
        self,
        conn,
        scope: str,
        key: str,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        request_hash = _hash_payload(payload)
        try:
            conn.execute(
                """
                INSERT INTO idempotency_keys (scope, key, request_hash, status)
                VALUES (?, ?, ?, 'PENDING')
                """,
                (scope, key, request_hash),
            )
            return None
        except Exception as error:
            if "UNIQUE constraint failed" not in str(error):
                raise

        record = conn.execute(
            """
            SELECT request_hash, status, response_body
            FROM idempotency_keys
            WHERE scope = ? AND key = ?
            """,
            (scope, key),
        ).fetchone()
        if record is None:
            raise AppError(409, "Idempotent request is still processing")
        if record["request_hash"] != request_hash:
            raise AppError(409, "Idempotency key conflict: request payload changed")
        if record["status"] != "COMPLETED" or record["response_body"] is None:
            raise AppError(409, "Idempotent request is still processing")
        return json.loads(record["response_body"])

    def _complete_idempotency(
        self,
        conn,
        scope: str,
        key: str,
        response_code: int,
        response_body: dict[str, Any],
    ) -> None:
        conn.execute(
            """
            UPDATE idempotency_keys
            SET status = 'COMPLETED',
                response_code = ?,
                response_body = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE scope = ? AND key = ?
            """,
            (response_code, json.dumps(response_body), scope, key),
        )
