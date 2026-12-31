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
        licence.clear_subscription_cache()

    def tearDown(self):
        licence.clear_subscription_cache()
        set_env(**self.previous)

    def test_mint_and_verify_round_trip(self):
        key = licence.mint_licence(email="Teacher@School.ca", exp=2_000_000_000, customer="cus_1", subscription="sub_1", device="device-aaa-111")
        payload = licence.verify_signature(key)
        self.assertEqual(payload["email"], "teacher@school.ca")
        self.assertEqual(payload["plan"], "plus")
        self.assertEqual(payload["customer"], "cus_1")
        self.assertEqual(payload["subscription"], "sub_1")
        self.assertEqual(payload["device"], "device-aaa-111")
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
        key = licence.mint_licence(email="a@b.ca", exp=exp, customer="cus_1", subscription="sub_1", device="device-aaa-111")
        result = licence.refresh_licence(key, "device-aaa-111", "Linux · Chrome")
        self.assertEqual(result["state"], "grace")
        self.assertTrue(result["plus"])
        self.assertEqual(result["device"], "device-aaa-111")

    def test_refresh_updates_expiry_from_active_subscription(self):
        key = licence.mint_licence(email="a@b.ca", exp=1_700_000_000, customer="cus_1", subscription="sub_1", device="device-aaa-111")
        set_env(STRIPE_SECRET_KEY="sk_test_123")
        store = {"metadata": {}}

        def fake_stripe(method, path, fields=None):
            if method == "GET" and path == "/subscriptions/sub_1":
                return {
                    "id": "sub_1",
                    "status": "active",
                    "customer": "cus_1",
                    "current_period_end": 2_100_000_000,
                    "metadata": dict(store["metadata"]),
                }
            if method == "POST" and path == "/subscriptions/sub_1":
                for name, value in (fields or {}).items():
                    store["metadata"][name.replace("metadata[", "").replace("]", "")] = value
                return {
                    "id": "sub_1",
                    "status": "active",
                    "customer": "cus_1",
                    "current_period_end": 2_100_000_000,
                    "metadata": dict(store["metadata"]),
                }
            raise AssertionError((method, path))

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.refresh_licence(key, "device-aaa-111", "Linux · Chrome")
        self.assertEqual(result["state"], "plus")
        self.assertEqual(result["exp"], 2_100_000_000)
        self.assertEqual(result["device"], "device-aaa-111")
        self.assertNotEqual(result["key"], key)

    def test_checkout_requires_configuration(self):
        with self.assertRaises(licence.LicenceError) as raised:
            licence.create_checkout_session("https://example.test/ok", "https://example.test/cancel")
        self.assertEqual(raised.exception.code, "unconfigured")
        self.assertIn("not configured", raised.exception.message)

    def test_checkout_session_allows_promo_codes_without_forcing_a_card(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")
        captured = {}

        def fake_stripe(method, path, fields=None):
            captured["method"] = method
            captured["path"] = path
            captured["fields"] = dict(fields or {})
            return {"id": "cs_promo", "url": "https://checkout.stripe.test/cs_promo"}

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.create_checkout_session("https://example.test/ok", "https://example.test/cancel")
        self.assertEqual(result["url"], "https://checkout.stripe.test/cs_promo")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["path"], "/checkout/sessions")
        self.assertEqual(captured["fields"]["allow_promotion_codes"], "true")
        self.assertEqual(captured["fields"]["payment_method_collection"], "if_required")
        self.assertEqual(captured["fields"]["mode"], "subscription")
        self.assertEqual(captured["fields"]["success_url"], "https://example.test/ok")
        self.assertEqual(captured["fields"]["cancel_url"], "https://example.test/cancel")
        self.assertEqual(captured["fields"]["managed_payments[enabled]"], "false")

    def test_checkout_retries_without_managed_payments_when_parameter_is_unknown(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")
        calls = []

        def fake_stripe(method, path, fields=None):
            payload = dict(fields or {})
            calls.append(payload)
            if payload.get("managed_payments[enabled]") == "false":
                raise licence.LicenceError(
                    "Received unknown parameter: managed_payments",
                    502,
                    "stripe",
                    stripe_error={"code": "parameter_unknown", "param": "managed_payments", "message": "Received unknown parameter: managed_payments"},
                )
            return {"id": "cs_legacy", "url": "https://checkout.stripe.test/cs_legacy"}

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.create_checkout_session("https://example.test/ok", "https://example.test/cancel")
        self.assertEqual(result["url"], "https://checkout.stripe.test/cs_legacy")
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["managed_payments[enabled]"], "false")
        self.assertNotIn("managed_payments[enabled]", calls[1])
        self.assertEqual(calls[1]["allow_promotion_codes"], "true")
        self.assertEqual(calls[1]["mode"], "subscription")

    def test_checkout_does_not_retry_unrelated_stripe_errors(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")
        calls = []

        def fake_stripe(method, path, fields=None):
            calls.append(dict(fields or {}))
            raise licence.LicenceError(
                "Invalid line_items[0]: the product tax code is missing.",
                502,
                "stripe",
                stripe_error={"message": "Invalid line_items[0]: the product tax code is missing."},
            )

        with patch("licence.stripe_request", side_effect=fake_stripe):
            with self.assertRaises(licence.LicenceError) as raised:
                licence.create_checkout_session("https://example.test/ok", "https://example.test/cancel")
        self.assertIn("tax code", raised.exception.message)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["managed_payments[enabled]"], "false")

    def test_checkout_session_mints_licence(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")

        store = {"metadata": {}}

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
                        "metadata": dict(store["metadata"]),
                    },
                }
            if path == "/subscriptions/sub_9":
                if method == "POST":
                    for name, value in (fields or {}).items():
                        store["metadata"][name.replace("metadata[", "").replace("]", "")] = value
                return {
                    "id": "sub_9",
                    "status": "active",
                    "customer": "cus_9",
                    "current_period_end": 2_000_000_111,
                    "metadata": dict(store["metadata"]),
                }
            raise AssertionError(path)

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.checkout_session_licence("cs_test", "device-aaa-111", "iPad · Safari")
        self.assertTrue(result["plus"])
        self.assertEqual(result["email"], "teacher@school.ca")
        self.assertEqual(result["subscription"], "sub_9")
        self.assertEqual(result["device"], "device-aaa-111")
        licence.verify_signature(result["key"])

    def test_zero_dollar_promo_checkout_mints_licence(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")
        store = {"metadata": {}}

        def fake_stripe(method, path, fields=None):
            if path.startswith("/checkout/sessions/cs_free"):
                return {
                    "id": "cs_free",
                    "status": "complete",
                    "payment_status": "no_payment_required",
                    "customer_email": "guest@school.ca",
                    "subscription": {
                        "id": "sub_free",
                        "status": "active",
                        "customer": "cus_free",
                        "current_period_end": 2_000_000_222,
                        "metadata": dict(store["metadata"]),
                    },
                }
            if path == "/subscriptions/sub_free":
                if method == "POST":
                    for name, value in (fields or {}).items():
                        store["metadata"][name.replace("metadata[", "").replace("]", "")] = value
                return {
                    "id": "sub_free",
                    "status": "active",
                    "customer": "cus_free",
                    "current_period_end": 2_000_000_222,
                    "metadata": dict(store["metadata"]),
                }
            raise AssertionError(path)

        with patch("licence.stripe_request", side_effect=fake_stripe):
            result = licence.checkout_session_licence("cs_free", "device-aaa-111", "Mac · Safari")
        self.assertTrue(result["plus"])
        self.assertEqual(result["email"], "guest@school.ca")
        self.assertEqual(result["subscription"], "sub_free")
        licence.verify_signature(result["key"])

    def test_unpaid_checkout_is_rejected(self):
        set_env(STRIPE_SECRET_KEY="sk_test_123", STRIPE_PRICE_ID="price_123")

        def fake_stripe(method, path, fields=None):
            return {
                "id": "cs_open",
                "status": "open",
                "payment_status": "unpaid",
            }

        with patch("licence.stripe_request", side_effect=fake_stripe):
            with self.assertRaises(licence.LicenceError) as raised:
                licence.checkout_session_licence("cs_open", "device-aaa-111", "Mac · Safari")
        self.assertEqual(raised.exception.code, "incomplete")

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

    def fetch(self, path):
        request = Request(self.url(path), method="GET")
        with urlopen(request, timeout=5) as response:
            return response.status, response.headers, response.read()

    def test_search_files_are_served_from_the_site_root(self):
        status, headers, body = self.fetch("/robots.txt")
        self.assertEqual(status, 200)
        self.assertIn("text/plain", headers.get("Content-Type", ""))
        text = body.decode("utf-8")
        self.assertIn("Sitemap: https://www.gather-ed.ca/sitemap.xml", text)
        self.assertIn("Disallow: /api/", text)

        status, headers, body = self.fetch("/sitemap.xml")
        self.assertEqual(status, 200)
        self.assertIn("xml", headers.get("Content-Type", ""))
        xml = body.decode("utf-8")
        self.assertIn("https://www.gather-ed.ca/", xml)
        self.assertIn("https://www.gather-ed.ca/Privacy.html", xml)
        self.assertIn("https://www.gather-ed.ca/EULA.html", xml)

        status, headers, body = self.fetch("/img/og-image.png")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "image/png")
        self.assertGreater(len(body), 1000)

        status, headers, body = self.fetch("/")
        self.assertEqual(status, 200)
        html = body.decode("utf-8")
        self.assertIn("Ontario Classroom Observation and Assessment App", html)
        self.assertIn('rel="canonical"', html)
        self.assertIn("Privacy.html", html)
        self.assertIn("EULA.html", html)
        self.assertIn("Gather Plus is CA$19 per year", html)
        self.assertIn('"price": "19.00"', html)
        self.assertNotIn("CA$20", html)
        self.assertNotIn("noindex", html)

    def test_config_reports_unconfigured_checkout(self):
        status, payload = self.request("/api/licence/config")
        self.assertEqual(status, 200)
        self.assertFalse(payload["checkout"])
        self.assertTrue(payload["signing"])
        self.assertTrue(payload["publicKey"])
        self.assertEqual(payload["freeClasses"], 1)
        self.assertEqual(payload["graceDays"], 30)
        self.assertEqual(payload["price"], "CA$19/year")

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
        key = licence.mint_licence(email="a@b.ca", exp=int(time.time()) + 3600, customer="cus_1", device="device-aaa-111")
        status, payload = self.request(
            "/api/licence/activate",
            method="POST",
            body={"key": key, "deviceId": "device-aaa-111", "deviceLabel": "Linux · Chrome"},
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
        key = licence.mint_licence(email="a@b.ca", exp=int(time.time()) - licence.GRACE_SECONDS - 10, device="device-aaa-111")
        status, payload = self.request(
            "/api/licence/activate",
            method="POST",
            body={"key": key, "deviceId": "device-aaa-111", "deviceLabel": "Linux · Chrome"},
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


class DeviceLimitTests(unittest.TestCase):
    def setUp(self):
        self.previous = {key: os.environ.get(key) for key in (
            "LICENCE_SIGNING_SECRET",
            "STRIPE_SECRET_KEY",
            "STRIPE_PRICE_ID",
            "STRIPE_WEBHOOK_SECRET",
        )}
        set_env(
            LICENCE_SIGNING_SECRET=SECRET,
            STRIPE_SECRET_KEY="sk_test_123",
            STRIPE_PRICE_ID="price_123",
            STRIPE_WEBHOOK_SECRET=WEBHOOK_SECRET,
        )
        licence.clear_subscription_cache()
        self.store = {
            "id": "sub_1",
            "status": "active",
            "customer": "cus_1",
            "current_period_end": int(time.time()) + 86400,
            "metadata": {},
        }

    def tearDown(self):
        licence.clear_subscription_cache()
        set_env(**self.previous)

    def fake_stripe(self, method, path, fields=None):
        if method == "GET" and path == "/subscriptions/sub_1":
            return {
                **self.store,
                "metadata": dict(self.store["metadata"]),
            }
        if method == "POST" and path == "/subscriptions/sub_1":
            for name, value in (fields or {}).items():
                self.store["metadata"][name.replace("metadata[", "").replace("]", "")] = value
            return {
                **self.store,
                "metadata": dict(self.store["metadata"]),
            }
        raise AssertionError((method, path, fields))

    def register(self, device_id, label="Device"):
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            return licence.register_device(self.store, device_id, label)

    def test_register_up_to_five_devices_and_reject_sixth(self):
        for index in range(1, 6):
            devices = self.register(f"device-{index:03d}-xxxx", f"Device {index}")
            self.assertEqual(len(devices), index)
        with self.assertRaises(licence.LicenceError) as raised:
            self.register("device-006-xxxx", "Device 6")
        self.assertEqual(raised.exception.code, "device_limit")
        self.assertEqual(len(raised.exception.devices), 5)

    def test_deactivate_frees_a_slot(self):
        for index in range(1, 6):
            self.register(f"device-{index:03d}-xxxx", f"Device {index}")
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            result = licence.deactivate_device("device-003-xxxx", key=licence.mint_licence(
                email="a@b.ca",
                exp=int(time.time()) + 3600,
                customer="cus_1",
                subscription="sub_1",
                device="device-001-xxxx",
            ))
        self.assertEqual(len(result["devices"]), 4)
        devices = self.register("device-006-xxxx", "Device 6")
        self.assertEqual(len(devices), 5)
        self.assertIn("device-006-xxxx", {item["id"] for item in devices})

    def test_activate_remints_key_for_a_new_device(self):
        first = None
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            first = licence.refresh_licence(
                licence.mint_licence(email="a@b.ca", exp=int(time.time()) + 3600, customer="cus_1", subscription="sub_1", device="device-aaa-111"),
                "device-aaa-111",
                "Mac · Safari",
            )
            second = licence.refresh_licence(first["key"], "device-bbb-222", "Windows · Chrome")
        self.assertEqual(second["device"], "device-bbb-222")
        self.assertNotEqual(second["key"], first["key"])
        payload = licence.verify_signature(second["key"])
        self.assertEqual(payload["device"], "device-bbb-222")
        self.assertEqual({item["id"] for item in second["devices"]}, {"device-aaa-111", "device-bbb-222"})

    def test_revoked_device_loses_entitlement_on_refresh(self):
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            minted = licence.refresh_licence(
                licence.mint_licence(email="a@b.ca", exp=int(time.time()) + 3600, customer="cus_1", subscription="sub_1", device="device-aaa-111"),
                "device-aaa-111",
                "Mac · Safari",
            )
            licence.deactivate_device("device-aaa-111", key=minted["key"])
            refreshed = licence.refresh_licence(minted["key"], "device-aaa-111", "Mac · Safari")
        self.assertTrue(refreshed["revoked"])
        self.assertFalse(refreshed["plus"])

    def test_metadata_values_stay_within_stripe_limit(self):
        long_label = "X" * 600
        encoded = licence.encode_device({"id": "device-aaa-111", "label": long_label, "at": 1_700_000_000})
        self.assertLessEqual(len(encoded), licence.META_VALUE_LIMIT)
        fields, cleaned = licence.device_metadata_fields([
            {"id": f"device-{index:03d}-xxxx", "label": long_label, "at": 1_700_000_000}
            for index in range(1, 7)
        ])
        self.assertEqual(len(cleaned), 5)
        for index in range(1, 6):
            self.assertLessEqual(len(fields[f"metadata[gather_dev_{index}]"]), licence.META_VALUE_LIMIT)


class LiveStatusTests(unittest.TestCase):
    def setUp(self):
        self.previous = {key: os.environ.get(key) for key in (
            "LICENCE_SIGNING_SECRET",
            "STRIPE_SECRET_KEY",
            "STRIPE_PRICE_ID",
            "STRIPE_WEBHOOK_SECRET",
        )}
        set_env(
            LICENCE_SIGNING_SECRET=SECRET,
            STRIPE_SECRET_KEY="sk_test_123",
            STRIPE_PRICE_ID="price_123",
            STRIPE_WEBHOOK_SECRET=WEBHOOK_SECRET,
        )
        licence.clear_subscription_cache()
        self.period_end = int(time.time()) + 86400
        self.store = {
            "id": "sub_1",
            "status": "active",
            "customer": "cus_1",
            "current_period_end": self.period_end,
            "cancel_at_period_end": False,
            "livemode": False,
            "created": 1_700_000_000,
            "metadata": {
                "gather_devices_set": "1",
                "gather_dev_1": "device-aaa-111|Mac · Safari|1700000000",
            },
        }
        self.calls = []

    def tearDown(self):
        licence.clear_subscription_cache()
        set_env(**self.previous)

    def fake_stripe(self, method, path, fields=None):
        self.calls.append((method, path, dict(fields or {})))
        if method == "GET" and path == "/subscriptions/sub_1":
            return {**self.store, "metadata": dict(self.store["metadata"])}
        if method == "POST" and path == "/subscriptions/sub_1":
            for name, value in (fields or {}).items():
                self.store["metadata"][name.replace("metadata[", "").replace("]", "")] = value
            return {**self.store, "metadata": dict(self.store["metadata"])}
        if method == "GET" and path == "/customers":
            return {"data": [{"id": "cus_1", "email": "a@b.ca"}]}
        if method == "GET" and path == "/subscriptions":
            cancelled = {
                "id": "sub_old",
                "status": "canceled",
                "customer": "cus_1",
                "current_period_end": self.period_end,
                "created": 1_700_000_100,
                "metadata": {},
            }
            return {"data": [cancelled, {**self.store, "metadata": dict(self.store["metadata"])}]}
        raise AssertionError((method, path, fields))

    def mint(self, subscription="sub_1"):
        return licence.mint_licence(
            email="a@b.ca",
            exp=self.period_end,
            customer="cus_1",
            subscription=subscription,
            device="device-aaa-111",
        )

    def test_cancelled_subscription_downgrades_immediately(self):
        self.store["status"] = "canceled"
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            result = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari")
        self.assertTrue(result["revoked"])
        self.assertFalse(result["plus"])
        self.assertEqual(result["reason"], "canceled")
        self.assertIn("Free plan", result["message"])
        self.assertEqual(self.store["metadata"].get("gather_dev_1"), "")

    def test_network_failure_does_not_downgrade(self):
        def fail_stripe(method, path, fields=None):
            raise licence.LicenceError("Stripe could not be reached.", 502, "stripe")

        with patch("licence.stripe_request", side_effect=fail_stripe):
            with self.assertRaises(licence.LicenceError) as raised:
                licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari")
        self.assertEqual(raised.exception.code, "stripe")
        self.assertIn("could not be reached", raised.exception.message)

    def test_missing_subscription_in_live_mode_is_a_sandbox_key(self):
        set_env(STRIPE_SECRET_KEY="sk_live_123")

        def missing(method, path, fields=None):
            raise licence.LicenceError(
                "No such subscription: 'sub_1'",
                502,
                "stripe",
                stripe_error={"code": "resource_missing", "http_status": 404, "message": "No such subscription: 'sub_1'"},
            )

        with patch("licence.stripe_request", side_effect=missing):
            result = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari")
        self.assertTrue(result["revoked"])
        self.assertFalse(result["plus"])
        self.assertEqual(result["reason"], "missing")
        self.assertIn("test mode", result["message"])

    def test_promo_zero_dollar_subscription_stays_active(self):
        self.store["status"] = "active"
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            result = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True)
        self.assertTrue(result["plus"])
        self.assertFalse(result.get("revoked"))
        self.assertEqual(result["subscription"], "sub_1")

    def test_cancel_at_period_end_stays_active_until_stripe_ends_it(self):
        self.store["cancel_at_period_end"] = True
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            result = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True)
        self.assertTrue(result["plus"])
        self.assertTrue(result["cancelAtPeriodEnd"])
        self.assertEqual(result["reason"], "cancel_at_period_end")

    def test_past_due_keeps_plus_through_short_grace_then_unpaid_downgrades(self):
        now = int(time.time())
        self.store["status"] = "past_due"
        self.store["current_period_end"] = now - 3600
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            kept = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True, now=now)
        self.assertTrue(kept["plus"])
        licence.clear_subscription_cache()
        self.store["status"] = "unpaid"
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            ended = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True, now=now)
        self.assertTrue(ended["revoked"])
        self.assertEqual(ended["reason"], "unpaid")

    def test_recover_returns_the_active_subscription_not_the_cancelled_one(self):
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            result = licence.recover_licence("a@b.ca", "device-aaa-111", "Mac · Safari")
        self.assertEqual(result["subscription"], "sub_1")
        self.assertTrue(result["plus"])

    def test_subscription_cache_avoids_repeat_stripe_lookups(self):
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True)
            first = len([call for call in self.calls if call[0] == "GET" and call[1] == "/subscriptions/sub_1"])
            licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True)
            second = len([call for call in self.calls if call[0] == "GET" and call[1] == "/subscriptions/sub_1"])
        self.assertEqual(first, 1)
        self.assertEqual(second, 1)

    def test_webhook_deleted_agrees_with_live_cancel_check(self):
        self.store["status"] = "canceled"
        event = {
            "type": "customer.subscription.deleted",
            "data": {"object": {**self.store, "object": "subscription", "metadata": dict(self.store["metadata"])}},
        }
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            minted = licence.webhook_licence(event)
            checked = licence.refresh_licence(self.mint(), "device-aaa-111", "Mac · Safari", check=True)
        self.assertIsNone(minted)
        self.assertTrue(checked["revoked"])
        self.assertFalse(licence.subscription_is_active(self.store))

    def test_webhook_invoice_paid_keeps_active_subscription(self):
        event = {
            "type": "invoice.paid",
            "data": {"object": {"object": "invoice", "subscription": "sub_1"}},
        }
        with patch("licence.stripe_request", side_effect=self.fake_stripe):
            minted = licence.webhook_licence(event)
        self.assertTrue(minted["plus"])
        self.assertEqual(minted["subscription"], "sub_1")


if __name__ == "__main__":
    unittest.main()
