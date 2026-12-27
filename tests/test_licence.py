#!/usr/bin/env python3
"""Tests for Gather Plus licence signing, grace, Stripe helpers, and HTTP routes."""

import hashlib
import hmac
import json
import os
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import licence
from serve import Handler


SECRET = "test-licence-signing-secret"
WEBHOOK_SECRET = "whsec_test_secret"


def set_env(**values):
    for key, value in values.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


class LicenceSigningTests(unittest.TestCase):
    def setUp(self):
        self.previous = {key: os.environ.get(key) for key in (
            "LICENCE_SIGNING_SECRET",
            "STRIPE_SECRET_KEY",
            "STRIPE_PRICE_ID",
            "STRIPE_WEBHOOK_SECRET",
        )}
        set_env(
            LICENCE_SIGNING_SECRET=SECRET,
            STRIPE_SECRET_KEY=None,
            STRIPE_PRICE_ID=None,
            STRIPE_WEBHOOK_SECRET=WEBHOOK_SECRET,
        )

    def tearDown(self):
        set_env(**self.previous)

    def test_mint_and_verify_round_trip(self):
        key = licence.mint_licence(email="Teacher@School.ca", exp=2_000_000_000, customer="cus_1", subscription="sub_1")
        payload = licence.verify_signature(key)
        self.assertEqual(payload["email"], "teacher@school.ca")
        self.assertEqual(payload["plan"], "plus")
        self.assertEqual(payload["customer"], "cus_1")
        self.assertEqual(payload["subscription"], "sub_1")
        self.assertTrue(key.startswith("GTHR1."))

    def test_tampered_key_is_rejected(self):
        key = licence.mint_licence(email="a@b.ca", exp=2_000_000_000)
        parts = key.split(".")
        parts[1] = parts[1][:-2] + ("A" if parts[1][-2] != "A" else "B") + parts[1][-1]
        with self.assertRaises(licence.LicenceError) as raised:
            licence.verify_signature(".".join(parts))
        self.assertEqual(raised.exception.code, "invalid")

    def test_missing_signing_secret_fails_clearly(self):
        set_env(LICENCE_SIGNING_SECRET=None)
        with self.assertRaises(licence.LicenceError) as raised:
            licence.mint_licence(email="a@b.ca", exp=2_000_000_000)
        self.assertEqual(raised.exception.status, 503)
        self.assertEqual(raised.exception.code, "unconfigured")

    def test_grace_period_keeps_plus_for_thirty_days(self):
        exp = 1_700_000_000
        payload = {"exp": exp, "plan": "plus", "v": 1}
        self.assertEqual(licence.entitlement_state(payload, now=exp), "plus")
        self.assertEqual(licence.entitlement_state(payload, now=exp + 10), "grace")
        self.assertTrue(licence.plus_active(payload, now=exp + licence.GRACE_SECONDS))
        self.assertEqual(licence.entitlement_state(payload, now=exp + licence.GRACE_SECONDS + 1), "expired")
        self.assertFalse(licence.plus_active(payload, now=exp + licence.GRACE_SECONDS + 1))

    def test_refresh_without_stripe_returns_signed_state(self):
        exp = int(time.time()) - 60
        key = licence.mint_licence(email="a@b.ca", exp=exp, customer="cus_1", subscription="sub_1")
        result = licence.refresh_licence(key)
        self.assertEqual(result["state"], "grace")
        self.assertTrue(result["plus"])
        self.assertEqual(result["key"], key)

    def test_refresh_updates_expiry_from_active_subscription(self):
        key = licence.mint_licence(email="a@b.ca", exp=1_700_000_000, customer="cus_1", subscription="sub_1")
        set_env(STRIPE_SECRET_KEY="sk_test_123")

        def fake_stripe(method, path, fields=None):
            self.assertEqual(path, "/subscriptions/sub_1")
            return {
                "id": "sub_1",
                "status": "active",
                "customer": "cus_1",
                "current_period_end": 2_100_000_000,
            }

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.refresh_licence(key)
        self.assertEqual(result["state"], "plus")
        self.assertEqual(result["exp"], 2_100_000_000)
        self.assertNotEqual(result["key"], key)

    def test_checkout_requires_configuration(self):
        with self.assertRaises(licence.LicenceError) as raised:
            licence.create_checkout_session("https://example.test/ok", "https://example.test/cancel")
        self.assertEqual(raised.exception.code, "unconfigured")
        self.assertIn("not configured", raised.exception.message)

    def test_checkout_session_mints_licence(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")

        def fake_stripe(method, path, fields=None):
            if path.startswith("/checkout/sessions/cs_test"):
                return {
                    "id": "cs_test",
                    "status": "complete",
                    "payment_status": "paid",
                    "customer_email": "teacher@school.ca",
                    "subscription": {
                        "id": "sub_9",
                        "status": "active",
                        "customer": "cus_9",
                        "current_period_end": 2_000_000_111,
                    },
                }
            raise AssertionError(path)

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.checkout_session_licence("cs_test")
        self.assertTrue(result["plus"])
        self.assertEqual(result["email"], "teacher@school.ca")
        self.assertEqual(result["subscription"], "sub_9")
        licence.verify_signature(result["key"])

    def test_webhook_signature_and_replay_window(self):
        payload = json.dumps({"id": "evt_1", "type": "ping", "data": {"object": {}}}).encode()
        timestamp = int(time.time())
        signed = f"{timestamp}.".encode() + payload
        digest = hmac.new(WEBHOOK_SECRET.encode(), signed, hashlib.sha256).hexdigest()
        event = licence.verify_webhook(payload, f"t={timestamp},v1={digest}", now=timestamp)
        self.assertEqual(event["id"], "evt_1")
        with self.assertRaises(licence.LicenceError):
            licence.verify_webhook(payload, f"t={timestamp},v1=deadbeef", now=timestamp)
        with self.assertRaises(licence.LicenceError):
            licence.verify_webhook(payload, f"t={timestamp},v1={digest}", now=timestamp + 1000)

    def test_subscription_period_end_reads_item_fallback(self):
        self.assertEqual(licence.subscription_period_end({"current_period_end": 123}), 123)
        self.assertEqual(licence.subscription_period_end({
            "items": {"data": [{"current_period_end": 456}]},
        }), 456)


class LicenceHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.previous = {key: os.environ.get(key) for key in (
            "LICENCE_SIGNING_SECRET",
            "STRIPE_SECRET_KEY",
            "STRIPE_PRICE_ID",
            "STRIPE_WEBHOOK_SECRET",
        )}
        set_env(
            LICENCE_SIGNING_SECRET=SECRET,
            STRIPE_SECRET_KEY=None,
            STRIPE_PRICE_ID=None,
            STRIPE_WEBHOOK_SECRET=WEBHOOK_SECRET,
        )
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        set_env(**cls.previous)

    def url(self, path):
        return f"http://127.0.0.1:{self.port}{path}"

    def request(self, path, method="GET", body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        request = Request(self.url(path), data=data, method=method, headers=headers or {})
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urlopen(request, timeout=5) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, json.load(error)

    def test_config_reports_unconfigured_checkout(self):
        status, payload = self.request("/api/licence/config")
        self.assertEqual(status, 200)
        self.assertFalse(payload["checkout"])
        self.assertTrue(payload["signing"])
        self.assertTrue(payload["publicKey"])
        self.assertEqual(payload["freeClasses"], 1)
        self.assertEqual(payload["graceDays"], 30)

    def test_checkout_without_stripe_returns_clear_message(self):
        status, payload = self.request(
            "/api/licence/checkout",
            method="POST",
            body={},
            headers={"X-Requested-With": "gather"},
        )
        self.assertEqual(status, 503)
        self.assertEqual(payload["error"], "unconfigured")
        self.assertIn("not configured", payload["message"])

    def test_activate_valid_and_invalid_keys(self):
        key = licence.mint_licence(email="a@b.ca", exp=int(time.time()) + 3600, customer="cus_1")
        status, payload = self.request(
            "/api/licence/activate",
            method="POST",
            body={"key": key},
            headers={"X-Requested-With": "gather"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["plus"])
        self.assertEqual(payload["email"], "a@b.ca")
        status, payload = self.request(
            "/api/licence/activate",
            method="POST",
            body={"key": "GTHR1.nope.nope"},
            headers={"X-Requested-With": "gather"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"], "invalid")

    def test_expired_key_past_grace_is_not_plus(self):
        key = licence.mint_licence(email="a@b.ca", exp=int(time.time()) - licence.GRACE_SECONDS - 10)
        status, payload = self.request(
            "/api/licence/activate",
            method="POST",
            body={"key": key},
            headers={"X-Requested-With": "gather"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["state"], "expired")
        self.assertFalse(payload["plus"])

    def test_licence_post_requires_gather_header(self):
        status, payload = self.request("/api/licence/activate", method="POST", body={"key": "x"})
        self.assertEqual(status, 403)

    def test_webhook_accepts_valid_signature(self):
        payload = json.dumps({"id": "evt_2", "type": "ping", "data": {"object": {}}}).encode()
        timestamp = int(time.time())
        digest = hmac.new(WEBHOOK_SECRET.encode(), f"{timestamp}.".encode() + payload, hashlib.sha256).hexdigest()
        request = Request(
            self.url("/api/stripe/webhook"),
            data=payload,
            method="POST",
            headers={"Stripe-Signature": f"t={timestamp},v1={digest}", "Content-Type": "application/json"},
        )
        with urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertTrue(json.load(response)["ok"])

    def test_webhook_rejects_bad_signature(self):
        payload = b'{"id":"evt_3"}'
        request = Request(
            self.url("/api/stripe/webhook"),
            data=payload,
            method="POST",
            headers={"Stripe-Signature": "t=1,v1=nope", "Content-Type": "application/json"},
        )
        with self.assertRaises(HTTPError) as raised:
            urlopen(request, timeout=5)
        self.assertEqual(raised.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
