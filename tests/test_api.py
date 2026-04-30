from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from forecasting_app.app import ForecastingApp, handle_request
from forecasting_app.errors import AppError


class ForecastingApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.db_path = str(Path(cls.temp_dir.name) / "test.db")
        cls.app = ForecastingApp(db_path=cls.db_path)

    @classmethod
    def tearDownClass(cls):
        cls.temp_dir.cleanup()

    def setUp(self):
        self.app.reset()

    def test_deposit_increases_balance(self):
        status, body = self.post(
            "/api/users/1/deposit",
            {"amount": 100},
            headers={"Idempotency-Key": "dep-1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["balance"], 100)

    def test_deposit_idempotency_only_applies_once(self):
        first = self.post(
            "/api/users/1/deposit",
            {"amount": 120},
            headers={"Idempotency-Key": "dep-repeat"},
        )
        second = self.post(
            "/api/users/1/deposit",
            {"amount": 120},
            headers={"Idempotency-Key": "dep-repeat"},
        )
        self.assertEqual(first, second)

        _, reconcile = self.get("/api/admin/reconcile", {"userId": 1})
        self.assertEqual(reconcile["recordedBalance"], 120)
        self.assertEqual(reconcile["computedBalance"], 120)

    def test_insufficient_balance_blocks_bet(self):
        status, body = self.post(
            "/api/bets",
            {"userId": 1, "gameId": "game-1", "amount": 50},
            headers={"Idempotency-Key": "bet-insufficient"},
            expect_error=True,
        )
        self.assertEqual(status, 409)
        self.assertIn("Insufficient", body["message"])

    def test_bet_idempotency_only_debits_once(self):
        self.post(
            "/api/users/1/deposit",
            {"amount": 200},
            headers={"Idempotency-Key": "dep-bet"},
        )
        first = self.post(
            "/api/bets",
            {"userId": 1, "gameId": "game-1", "amount": 50},
            headers={"Idempotency-Key": "bet-repeat"},
        )
        second = self.post(
            "/api/bets",
            {"userId": 1, "gameId": "game-1", "amount": 50},
            headers={"Idempotency-Key": "bet-repeat"},
        )
        self.assertEqual(first, second)

        _, reconcile = self.get("/api/admin/reconcile", {"userId": 1})
        self.assertEqual(reconcile["recordedBalance"], 150)
        self.assertEqual(reconcile["ledgerEntryCount"], 2)

    def test_win_settlement_credits_balance(self):
        self.post(
            "/api/users/1/deposit",
            {"amount": 100},
            headers={"Idempotency-Key": "dep-win"},
        )
        _, bet = self.post(
            "/api/bets",
            {"userId": 1, "gameId": "game-2", "amount": 40},
            headers={"Idempotency-Key": "bet-win"},
        )
        status, settle = self.post(
            f"/api/bets/{bet['betId']}/settle",
            {"result": "WIN"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(settle["balance"], 140)

    def test_settled_bet_cannot_be_settled_twice(self):
        self.post(
            "/api/users/1/deposit",
            {"amount": 100},
            headers={"Idempotency-Key": "dep-double"},
        )
        _, bet = self.post(
            "/api/bets",
            {"userId": 1, "gameId": "game-3", "amount": 20},
            headers={"Idempotency-Key": "bet-double"},
        )
        self.post(f"/api/bets/{bet['betId']}/settle", {"result": "LOSE"})
        status, body = self.post(
            f"/api/bets/{bet['betId']}/settle",
            {"result": "WIN"},
            expect_error=True,
        )
        self.assertEqual(status, 409)
        self.assertIn("already", body["message"])

    def test_cancel_refunds_and_reconcile_is_clean(self):
        self.post(
            "/api/users/1/deposit",
            {"amount": 100},
            headers={"Idempotency-Key": "dep-cancel"},
        )
        _, bet = self.post(
            "/api/bets",
            {"userId": 1, "gameId": "game-4", "amount": 30},
            headers={"Idempotency-Key": "bet-cancel"},
        )
        status, cancel = self.post(f"/api/bets/{bet['betId']}/cancel", {})
        self.assertEqual(status, 200)
        self.assertEqual(cancel["balance"], 100)

        _, reconcile = self.get("/api/admin/reconcile", {"userId": 1})
        self.assertEqual(reconcile["anomalies"], [])
        self.assertTrue(reconcile["balanceMatches"])

    def post(self, path, payload, headers=None, expect_error=False):
        return self._send(
            method="POST",
            path=path,
            payload=payload,
            headers={"Content-Type": "application/json", **(headers or {})},
            expect_error=expect_error,
        )

    def get(self, path, query=None, expect_error=False):
        query_string = ""
        if query:
            pairs = [f"{key}={value}" for key, value in query.items()]
            query_string = f"?{'&'.join(pairs)}"
        return self._send(
            method="GET",
            path=f"{path}{query_string}",
            payload=None,
            headers={},
            expect_error=expect_error,
        )

    def _send(self, method, path, payload, headers, expect_error=False):
        try:
            body, status = handle_request(method, path, payload, headers, self.app)
            return status, body
        except AppError as error:
            if not expect_error:
                raise
            return error.status_code, {"message": error.message, "details": error.details}


if __name__ == "__main__":
    unittest.main()
