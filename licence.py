"""Signed Gather Plus licence keys and Stripe helpers.

Gather has no database. A licence key is a signed token the browser can keep
in localStorage. The server mints a key after Stripe Checkout, and can refresh
the expiry from Stripe when the teacher is online.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

PLAN = "plus"
KEY_PREFIX = "GTHR1"
GRACE_SECONDS = 30 * 24 * 3600
YEAR_SECONDS = 365 * 24 * 3600
PAST_DUE_GRACE_SECONDS = 7 * 24 * 3600
DEVICE_LIMIT = 5
META_VALUE_LIMIT = 500
DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
STRIPE_API = "https://api.stripe.com/v1"
UA = "Gather/2.3"
SUBSCRIPTION_CACHE_SECONDS = 45
ENDED_STATUSES = {"canceled", "incomplete_expired", "incomplete", "unpaid", "paused"}

_subscription_cache = {}
_subscription_cache_lock = threading.Lock()


class LicenceError(Exception):
    def __init__(self, message, status=400, code="invalid", devices=None, stripe_error=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.devices = devices
        self.stripe_error = stripe_error or {}


def env(name, default=""):
    return str(os.environ.get(name, default) or default).strip()


def signing_secret():
    return env("LICENCE_SIGNING_SECRET")


def stripe_secret():
    return env("STRIPE_SECRET_KEY")


def stripe_live_mode():
    secret = stripe_secret()
    return secret.startswith("sk_live_") or secret.startswith("rk_live_")


def stripe_price_id():
    return env("STRIPE_PRICE_ID")


def stripe_webhook_secret():
    return env("STRIPE_WEBHOOK_SECRET")


def signing_ready():
    return bool(signing_secret())


def checkout_ready():
    return bool(stripe_secret() and stripe_price_id() and signing_ready())


def portal_ready():
    return bool(stripe_secret() and signing_ready())


def webhook_ready():
    return bool(stripe_webhook_secret())


def b64url_encode(raw):
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def b64url_decode(text):
    padded = str(text or "") + "=" * ((4 - len(str(text or "")) % 4) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def _private_key():
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    secret = signing_secret()
    if not secret:
        raise LicenceError("Licence signing is not configured on this server.", 503, "unconfigured")
    seed = hashlib.sha256(f"gather-licence:{secret}".encode()).digest()
    return Ed25519PrivateKey.from_private_bytes(seed)


def public_key_bytes():
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    return _private_key().public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def public_key_b64():
    if not signing_ready():
        return ""
    return b64url_encode(public_key_bytes())


def canonical_payload(payload):
    return json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")


def clean_device_id(value, required=True):
    text = str(value or "").strip()
    if not text:
        if required:
            raise LicenceError("This browser needs a device ID before Gather Plus can be activated.", 400, "invalid")
        return ""
    if not DEVICE_ID_RE.match(text):
        raise LicenceError("That device ID is not valid.", 400, "invalid")
    return text


def clean_device_label(value):
    text = re.sub(r"[|\r\n]+", " ", str(value or "")).strip()
    return (text or "Device")[:40]


def encode_device(device):
    device_id = clean_device_id(device.get("id"))
    label = clean_device_label(device.get("label"))
    stamp = int(device.get("at") or time.time())
    value = f"{device_id}|{label}|{stamp}"
    while len(value) > META_VALUE_LIMIT and label:
        label = label[:-1]
        value = f"{device_id}|{label}|{stamp}"
    if len(value) > META_VALUE_LIMIT:
        raise LicenceError("The device record is too large for Stripe metadata.", 500, "invalid")
    return value


def decode_device(value):
    text = str(value or "").strip()
    if not text:
        return None
    parts = text.split("|")
    if len(parts) < 3:
        return None
    try:
        device_id = clean_device_id(parts[0])
        stamp = int(parts[-1])
    except (LicenceError, ValueError):
        return None
    label = clean_device_label("|".join(parts[1:-1]))
    return {"id": device_id, "label": label, "at": stamp}


def devices_from_subscription(subscription):
    metadata = (subscription or {}).get("metadata") or {}
    found = []
    seen = set()
    for index in range(1, DEVICE_LIMIT + 1):
        device = decode_device(metadata.get(f"gather_dev_{index}"))
        if not device or device["id"] in seen:
            continue
        seen.add(device["id"])
        found.append(device)
    return found


def device_metadata_fields(devices):
    fields = {}
    cleaned = []
    seen = set()
    for device in devices or []:
        device_id = clean_device_id(device.get("id"))
        if device_id in seen:
            continue
        seen.add(device_id)
        cleaned.append({
            "id": device_id,
            "label": clean_device_label(device.get("label")),
            "at": int(device.get("at") or time.time()),
        })
        if len(cleaned) >= DEVICE_LIMIT:
            break
    for index in range(1, DEVICE_LIMIT + 1):
        key = f"metadata[gather_dev_{index}]"
        fields[key] = encode_device(cleaned[index - 1]) if index <= len(cleaned) else ""
    fields["metadata[gather_devices_set]"] = "1"
    return fields, cleaned


def save_subscription_devices(subscription_id, devices):
    fields, cleaned = device_metadata_fields(devices)
    updated = stripe_request("POST", f"/subscriptions/{subscription_id}", fields)
    invalidate_subscription_cache(subscription_id)
    if isinstance(updated, dict):
        store_subscription_cache(updated)
        updated["metadata"] = {
            **((updated.get("metadata") or {})),
            **{f"gather_dev_{index}": fields[f"metadata[gather_dev_{index}]"] for index in range(1, DEVICE_LIMIT + 1)},
        }
    return updated, cleaned


def register_device(subscription, device_id, label, now=None, touch=True):
    device_id = clean_device_id(device_id)
    label = clean_device_label(label)
    stamp = int(now if now is not None else time.time())
    devices = devices_from_subscription(subscription)
    for device in devices:
        if device["id"] == device_id:
            if not touch:
                return devices
            device["label"] = label or device["label"]
            device["at"] = stamp
            if stripe_secret() and subscription.get("id"):
                save_subscription_devices(subscription["id"], devices)
            return devices
    if len(devices) >= DEVICE_LIMIT:
        raise LicenceError(
            "This Gather Plus licence is already active on 5 devices. Deactivate one device to add this one.",
            409,
            "device_limit",
            devices=devices,
        )
    devices.append({"id": device_id, "label": label, "at": stamp})
    if stripe_secret() and subscription.get("id"):
        save_subscription_devices(subscription["id"], devices)
    return devices


def release_subscription_devices(subscription):
    subscription_id = (subscription or {}).get("id") or ""
    if not subscription_id or not stripe_secret():
        return
    if not devices_from_subscription(subscription) and str(((subscription.get("metadata") or {}).get("gather_devices_set") or "")) != "1":
        return
    try:
        save_subscription_devices(subscription_id, [])
    except LicenceError:
        invalidate_subscription_cache(subscription_id)


def mint_licence(*, email, exp, customer="", subscription="", device="", issued_at=None):
    now = int(issued_at if issued_at is not None else time.time())
    payload = {
        "customer": str(customer or ""),
        "device": str(device or ""),
        "email": str(email or "").strip().lower(),
        "exp": int(exp),
        "iat": now,
        "plan": PLAN,
        "subscription": str(subscription or ""),
        "v": 1,
    }
    body = canonical_payload(payload)
    signature = _private_key().sign(body)
    return f"{KEY_PREFIX}.{b64url_encode(body)}.{b64url_encode(signature)}"


def parse_licence_key(key):
    text = str(key or "").strip().replace(" ", "").replace("\n", "")
    parts = text.split(".")
    if len(parts) != 3 or parts[0] != KEY_PREFIX:
        raise LicenceError("That licence key is not valid.", 400, "invalid")
    try:
        body = b64url_decode(parts[1])
        signature = b64url_decode(parts[2])
        payload = json.loads(body.decode("utf-8"))
    except (ValueError, json.JSONDecodeError, UnicodeDecodeError):
        raise LicenceError("That licence key is not valid.", 400, "invalid")
    if not isinstance(payload, dict):
        raise LicenceError("That licence key is not valid.", 400, "invalid")
    return payload, body, signature


def verify_signature(key):
    from cryptography.exceptions import InvalidSignature

    payload, body, signature = parse_licence_key(key)
    if not signing_ready():
        raise LicenceError("Licence signing is not configured on this server.", 503, "unconfigured")
    try:
        _private_key().public_key().verify(signature, body)
    except InvalidSignature:
        raise LicenceError("That licence key is not valid.", 400, "invalid")
    if payload.get("v") != 1 or payload.get("plan") != PLAN:
        raise LicenceError("That licence key is not valid.", 400, "invalid")
    if not isinstance(payload.get("exp"), int):
        raise LicenceError("That licence key is not valid.", 400, "invalid")
    return payload


def entitlement_state(payload, now=None, grace=GRACE_SECONDS):
    current = int(now if now is not None else time.time())
    exp = int(payload.get("exp") or 0)
    if current <= exp:
        return "plus"
    if current <= exp + int(grace):
        return "grace"
    return "expired"


def plus_active(payload, now=None, grace=GRACE_SECONDS):
    return entitlement_state(payload, now=now, grace=grace) in {"plus", "grace"}


def public_licence(payload, key, now=None):
    state = entitlement_state(payload, now=now)
    exp = int(payload.get("exp") or 0)
    return {
        "key": key,
        "email": payload.get("email") or "",
        "plan": payload.get("plan") or PLAN,
        "exp": exp,
        "graceUntil": exp + GRACE_SECONDS,
        "customer": payload.get("customer") or "",
        "subscription": payload.get("subscription") or "",
        "device": payload.get("device") or "",
        "state": state,
        "plus": state in {"plus", "grace"},
    }


def stripe_request(method, path, fields=None):
    secret = stripe_secret()
    if not secret:
        raise LicenceError("Stripe is not configured on this server.", 503, "unconfigured")
    url = f"{STRIPE_API}{path}"
    data = None
    headers = {"Authorization": f"Bearer {secret}", "User-Agent": UA}
    if method == "GET":
        if fields:
            url = f"{url}?{urlencode(fields, doseq=True)}"
    else:
        data = urlencode(fields or {}, doseq=True).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(request, timeout=25) as response:
            return json.load(response)
    except HTTPError as error:
        try:
            payload = json.load(error)
        except Exception:
            payload = {}
        stripe_error = dict(payload.get("error") or {})
        stripe_error["http_status"] = error.code
        message = stripe_error.get("message") or "Stripe could not complete that request."
        raise LicenceError(message, 502, "stripe", stripe_error=stripe_error) from error
    except LicenceError:
        raise
    except Exception as error:
        raise LicenceError("Stripe could not be reached.", 502, "stripe") from error


def subscription_period_end(subscription):
    if not isinstance(subscription, dict):
        return 0
    end = subscription.get("current_period_end")
    if isinstance(end, int) and end > 0:
        return end
    items = ((subscription.get("items") or {}).get("data") or [])
    for item in items:
        item_end = item.get("current_period_end") if isinstance(item, dict) else None
        if isinstance(item_end, int) and item_end > 0:
            return item_end
    return 0


def stripe_resource_missing(error):
    details = getattr(error, "stripe_error", None) or {}
    code = str(details.get("code") or "").lower()
    status = details.get("http_status")
    message = str(getattr(error, "message", "") or error).lower()
    return code == "resource_missing" or status == 404 or "no such subscription" in message or "no such customer" in message


def clear_subscription_cache():
    with _subscription_cache_lock:
        _subscription_cache.clear()


def invalidate_subscription_cache(subscription_id):
    if not subscription_id:
        return
    with _subscription_cache_lock:
        _subscription_cache.pop(str(subscription_id), None)


def cached_subscription(subscription_id):
    if not subscription_id:
        return None
    with _subscription_cache_lock:
        entry = _subscription_cache.get(str(subscription_id))
    if not entry:
        return None
    stamped, payload = entry
    if time.time() - stamped > SUBSCRIPTION_CACHE_SECONDS:
        invalidate_subscription_cache(subscription_id)
        return None
    return payload


def store_subscription_cache(subscription):
    subscription_id = str((subscription or {}).get("id") or "")
    if not subscription_id:
        return
    with _subscription_cache_lock:
        _subscription_cache[subscription_id] = (time.time(), subscription)


def subscription_entitlement(subscription, now=None):
    """Decide whether a Stripe subscription currently grants Gather Plus.

    active / trialing stay Plus, including cancel_at_period_end until Stripe
    ends the subscription. past_due stays Plus until current_period_end, then
    for 7 more days while Stripe retries the card. unpaid, canceled,
    incomplete, incomplete_expired, paused, missing, and deleted subscriptions
    do not grant Plus.
    """
    current = int(now if now is not None else time.time())
    if not isinstance(subscription, dict):
        return {"plus": False, "reason": "missing", "status": "", "exp": 0, "cancelAtPeriodEnd": False}
    status = str(subscription.get("status") or "")
    exp = subscription_period_end(subscription)
    cancel_at_period_end = bool(subscription.get("cancel_at_period_end"))
    if status in {"active", "trialing"}:
        reason = "cancel_at_period_end" if cancel_at_period_end else status
        return {"plus": True, "reason": reason, "status": status, "exp": exp, "cancelAtPeriodEnd": cancel_at_period_end}
    if status == "past_due":
        deadline = (exp or current) + PAST_DUE_GRACE_SECONDS
        if current <= deadline:
            return {"plus": True, "reason": "past_due", "status": status, "exp": exp or deadline, "cancelAtPeriodEnd": cancel_at_period_end}
        return {"plus": False, "reason": "past_due", "status": status, "exp": exp, "cancelAtPeriodEnd": cancel_at_period_end}
    reason = status or "inactive"
    if status in ENDED_STATUSES:
        reason = status
    return {"plus": False, "reason": reason, "status": status, "exp": exp, "cancelAtPeriodEnd": cancel_at_period_end}


def subscription_is_active(subscription, now=None):
    return bool(subscription_entitlement(subscription, now=now)["plus"])


def subscription_mode_mismatch(subscription):
    if not isinstance(subscription, dict) or "livemode" not in subscription:
        return False
    return bool(subscription.get("livemode")) != stripe_live_mode()


def missing_subscription_message():
    if stripe_live_mode():
        return "This licence key is from Stripe test mode or its subscription no longer exists. Subscribe again on this site, or use Find Licence with your checkout email."
    return "This Gather Plus subscription could not be found. It may have been cancelled, deleted, or created in a different Stripe mode."


def ended_subscription_message(reason):
    if reason == "unpaid":
        return "This Gather Plus subscription is unpaid. You're on the Free plan. Extra classes stay readable and exportable, and are read-only until you subscribe again."
    if reason == "past_due":
        return "This Gather Plus subscription is past due and the short payment grace has ended. You're on the Free plan until payment succeeds."
    if reason in {"canceled", "incomplete_expired", "deleted", "missing"}:
        return "This Gather Plus subscription has ended. You're on the Free plan. Extra classes stay readable and exportable, and are read-only until you subscribe again."
    return "This Gather Plus subscription is not active. You're on the Free plan. Extra classes stay readable and exportable, and are read-only until you subscribe again."


def revoked_licence(payload, key, *, reason, message, devices=None, now=None):
    result = public_licence(payload, key, now=now)
    result["plus"] = False
    result["revoked"] = True
    result["reason"] = reason
    result["message"] = message
    result["error"] = reason
    result["devices"] = devices or []
    result["deviceLimit"] = DEVICE_LIMIT
    result["state"] = "expired"
    return result


def load_subscription(subscription_id, max_age=SUBSCRIPTION_CACHE_SECONDS):
    if not subscription_id:
        return None
    if max_age:
        cached = cached_subscription(subscription_id)
        if cached is not None:
            return cached
    subscription = stripe_request("GET", f"/subscriptions/{subscription_id}")
    if isinstance(subscription, dict):
        store_subscription_cache(subscription)
    return subscription


def mint_from_subscription(subscription, email="", device=""):
    customer = subscription.get("customer")
    if isinstance(customer, dict):
        email = email or customer.get("email") or ""
        customer = customer.get("id") or ""
    exp = subscription_period_end(subscription) or int(time.time()) + YEAR_SECONDS
    if str(subscription.get("status") or "") == "past_due":
        exp = max(exp, (subscription_period_end(subscription) or int(time.time())) + PAST_DUE_GRACE_SECONDS)
    return mint_licence(
        email=email,
        exp=exp,
        customer=str(customer or ""),
        subscription=str(subscription.get("id") or ""),
        device=device,
    )


def bind_subscription_device(subscription, device_id, label, email="", touch=True):
    devices = []
    if stripe_secret() and subscription.get("id") and device_id:
        devices = register_device(subscription, device_id, label, touch=touch)
        subscription = load_subscription(subscription["id"], max_age=0 if touch else SUBSCRIPTION_CACHE_SECONDS) or subscription
    key = mint_from_subscription(subscription, email=email, device=device_id)
    payload = verify_signature(key)
    result = public_licence(payload, key)
    result["devices"] = devices or devices_from_subscription(subscription)
    result["deviceLimit"] = DEVICE_LIMIT
    return result


def checkout_session_licence(session_id, device_id="", label=""):
    session_id = str(session_id or "").strip()
    if not session_id.startswith("cs_"):
        raise LicenceError("That checkout session is not valid.", 400, "invalid")
    session = stripe_request("GET", f"/checkout/sessions/{session_id}", {
        "expand[]": ["subscription", "customer"],
    })
    payment_status = str(session.get("payment_status") or "")
    if session.get("status") != "complete" or payment_status not in {"paid", "no_payment_required"}:
        raise LicenceError("Checkout is not finished yet.", 402, "incomplete")
    subscription = session.get("subscription")
    if isinstance(subscription, str):
        subscription = load_subscription(subscription)
    if not subscription_is_active(subscription or {}):
        raise LicenceError("That Gather Plus subscription is not active.", 402, "inactive")
    customer = session.get("customer")
    email = session.get("customer_details", {}).get("email") or session.get("customer_email") or ""
    if isinstance(customer, dict):
        email = email or customer.get("email") or ""
    device_id = clean_device_id(device_id, required=bool(device_id) or True)
    return bind_subscription_device(subscription, device_id, label, email=email)


def unknown_managed_payments_parameter(error):
    details = getattr(error, "stripe_error", None) or {}
    code = str(details.get("code") or "").lower()
    param = str(details.get("param") or "").lower()
    message = str(getattr(error, "message", "") or error).lower()
    mentions = "managed_payments" in param or "managed_payments" in message
    unknown = code == "parameter_unknown" or "unknown parameter" in message
    return mentions and unknown


def checkout_session_fields(success_url, cancel_url, disable_managed_payments=True):
    fields = {
        "mode": "subscription",
        "success_url": success_url,
        "cancel_url": cancel_url,
        "line_items[0][price]": stripe_price_id(),
        "line_items[0][quantity]": "1",
        "allow_promotion_codes": "true",
        "payment_method_collection": "if_required",
        "billing_address_collection": "auto",
    }
    if disable_managed_payments:
        fields["managed_payments[enabled]"] = "false"
    return fields


def create_checkout_session(success_url, cancel_url):
    if not checkout_ready():
        raise LicenceError("Gather Plus checkout is not configured on this server yet.", 503, "unconfigured")
    fields = checkout_session_fields(success_url, cancel_url)
    try:
        session = stripe_request("POST", "/checkout/sessions", fields)
    except LicenceError as error:
        if error.code != "stripe" or not unknown_managed_payments_parameter(error):
            raise
        session = stripe_request("POST", "/checkout/sessions", checkout_session_fields(
            success_url, cancel_url, disable_managed_payments=False,
        ))
    url = session.get("url") or ""
    if not url:
        raise LicenceError("Stripe did not return a checkout page.", 502, "stripe")
    return {"id": session.get("id") or "", "url": url}


def create_portal_session(customer_id, return_url):
    if not portal_ready():
        raise LicenceError("Subscription management is not configured on this server yet.", 503, "unconfigured")
    if not customer_id:
        raise LicenceError("This licence key is missing a Stripe customer.", 400, "invalid")
    session = stripe_request("POST", "/billing_portal/sessions", {
        "customer": customer_id,
        "return_url": return_url,
    })
    url = session.get("url") or ""
    if not url:
        raise LicenceError("Stripe did not return a billing page.", 502, "stripe")
    return {"url": url}


def load_live_subscription(subscription_id):
    try:
        return load_subscription(subscription_id)
    except LicenceError as error:
        if stripe_resource_missing(error):
            return None
        raise


def refresh_licence(key, device_id="", label="", now=None, check=False):
    payload = verify_signature(key)
    device_id = clean_device_id(device_id or payload.get("device") or "", required=True)
    subscription_id = payload.get("subscription") or ""
    if stripe_secret() and subscription_id:
        subscription = load_live_subscription(subscription_id)
        if subscription is None:
            return revoked_licence(
                payload,
                key,
                reason="missing",
                message=missing_subscription_message(),
                now=now,
            )
        if subscription_mode_mismatch(subscription):
            return revoked_licence(
                payload,
                key,
                reason="test_mode",
                message=missing_subscription_message(),
                now=now,
            )
        entitlement = subscription_entitlement(subscription, now=now)
        if not entitlement["plus"]:
            release_subscription_devices(subscription)
            return revoked_licence(
                payload,
                key,
                reason=entitlement["reason"] or "canceled",
                message=ended_subscription_message(entitlement["reason"]),
                devices=[],
                now=now,
            )
        registered = {item["id"] for item in devices_from_subscription(subscription)}
        if payload.get("device") and payload.get("device") != device_id and device_id not in registered and len(registered) >= DEVICE_LIMIT:
            raise LicenceError(
                "This Gather Plus licence is already active on 5 devices. Deactivate one device to add this one.",
                409,
                "device_limit",
                devices=devices_from_subscription(subscription),
            )
        initialized = str(((subscription.get("metadata") or {}).get("gather_devices_set") or "")) == "1"
        if payload.get("device") == device_id and initialized and device_id not in registered:
            result = public_licence(payload, key, now=now)
            result["plus"] = False
            result["revoked"] = True
            result["reason"] = "revoked"
            result["message"] = "This device is no longer active on the Gather Plus licence."
            result["devices"] = devices_from_subscription(subscription)
            result["deviceLimit"] = DEVICE_LIMIT
            return result
        result = bind_subscription_device(
            subscription,
            device_id,
            label or "",
            email=payload.get("email") or "",
            touch=not check,
        )
        result["reason"] = entitlement["reason"]
        result["cancelAtPeriodEnd"] = entitlement["cancelAtPeriodEnd"]
        return result
    fresh = mint_licence(
        email=payload.get("email") or "",
        exp=payload.get("exp"),
        customer=payload.get("customer") or "",
        subscription=subscription_id,
        device=device_id,
        issued_at=payload.get("iat"),
    )
    fresh_payload = verify_signature(fresh)
    result = public_licence(fresh_payload, fresh, now=now)
    result["devices"] = [{"id": device_id, "label": clean_device_label(label), "at": int(time.time())}]
    result["deviceLimit"] = DEVICE_LIMIT
    return result


def entitled_subscriptions_for_email(address):
    found = stripe_request("GET", "/customers", {"email": address, "limit": "10"})
    chosen = []
    for customer in found.get("data") or []:
        customer_id = customer.get("id") or ""
        if not customer_id:
            continue
        subscriptions = stripe_request("GET", "/subscriptions", {
            "customer": customer_id,
            "status": "all",
            "limit": "100",
        })
        for subscription in subscriptions.get("data") or []:
            if subscription_mode_mismatch(subscription):
                continue
            entitlement = subscription_entitlement(subscription)
            if entitlement["plus"]:
                chosen.append((entitlement["exp"] or 0, int(subscription.get("created") or 0), subscription))
    chosen.sort(key=lambda row: (row[0], row[1]), reverse=True)
    return [row[2] for row in chosen]


def recover_licence(email, device_id="", label=""):
    address = str(email or "").strip().lower()
    if "@" not in address or len(address) > 254:
        raise LicenceError("Enter the email address used at checkout.", 400, "invalid")
    if not portal_ready():
        raise LicenceError("Licence recovery is not configured on this server yet.", 503, "unconfigured")
    matches = entitled_subscriptions_for_email(address)
    if matches:
        return bind_subscription_device(matches[0], clean_device_id(device_id), label, email=address)
    raise LicenceError("No active Gather Plus subscription was found for that email.", 404, "not_found")


def subscription_from_key_or_email(key="", email=""):
    if key:
        payload = verify_signature(key)
        subscription_id = payload.get("subscription") or ""
        if not subscription_id:
            raise LicenceError("This licence key is missing a Stripe subscription.", 400, "invalid")
        if not stripe_secret():
            raise LicenceError("Stripe is not configured on this server.", 503, "unconfigured")
        subscription = load_live_subscription(subscription_id)
        if subscription is None or subscription_mode_mismatch(subscription) or not subscription_is_active(subscription):
            raise LicenceError(ended_subscription_message("canceled"), 402, "inactive")
        return subscription, payload
    address = str(email or "").strip().lower()
    if "@" not in address or len(address) > 254:
        raise LicenceError("Enter a licence key or the email address used at checkout.", 400, "invalid")
    if not portal_ready():
        raise LicenceError("Licence recovery is not configured on this server yet.", 503, "unconfigured")
    matches = entitled_subscriptions_for_email(address)
    if matches:
        subscription = matches[0]
        return subscription, {"email": address, "subscription": subscription.get("id") or ""}
    raise LicenceError("No active Gather Plus subscription was found for that email.", 404, "not_found")


def list_devices(key="", email=""):
    if not stripe_secret():
        return {"devices": [], "deviceLimit": DEVICE_LIMIT, "offline": True}
    subscription, _payload = subscription_from_key_or_email(key, email)
    return {
        "devices": devices_from_subscription(subscription),
        "deviceLimit": DEVICE_LIMIT,
        "subscription": subscription.get("id") or "",
    }


def deactivate_device(device_id, key="", email=""):
    device_id = clean_device_id(device_id)
    if not stripe_secret():
        raise LicenceError("Stripe is not configured on this server.", 503, "unconfigured")
    subscription, _payload = subscription_from_key_or_email(key, email)
    devices = [item for item in devices_from_subscription(subscription) if item["id"] != device_id]
    save_subscription_devices(subscription.get("id"), devices)
    return {"devices": devices, "deviceLimit": DEVICE_LIMIT, "removed": device_id}


def verify_webhook(payload, header, secret=None, now=None, tolerance=300):
    secret = secret if secret is not None else stripe_webhook_secret()
    if not secret:
        raise LicenceError("Stripe webhooks are not configured on this server.", 503, "unconfigured")
    items = {}
    for part in str(header or "").split(","):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        items.setdefault(name.strip(), []).append(value.strip())
    try:
        timestamp = int((items.get("t") or [""])[0])
    except ValueError:
        raise LicenceError("The Stripe webhook signature is not valid.", 400, "invalid")
    current = int(now if now is not None else time.time())
    if abs(current - timestamp) > int(tolerance):
        raise LicenceError("The Stripe webhook signature is too old.", 400, "invalid")
    signed = f"{timestamp}.".encode() + payload
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    signatures = items.get("v1") or []
    if not any(hmac.compare_digest(expected, given) for given in signatures):
        raise LicenceError("The Stripe webhook signature is not valid.", 400, "invalid")
    try:
        event = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise LicenceError("The Stripe webhook payload is not valid.", 400, "invalid")
    return event


def webhook_subscription(event):
    data = ((event or {}).get("data") or {}).get("object") or {}
    subscription = data if data.get("object") == "subscription" else None
    subscription_id = data.get("subscription") if not subscription else data.get("id")
    if isinstance(subscription_id, dict):
        subscription = subscription_id
        subscription_id = subscription.get("id")
    if subscription_id:
        invalidate_subscription_cache(subscription_id)
    if not subscription and subscription_id and stripe_secret():
        try:
            subscription = load_subscription(subscription_id, max_age=0)
        except LicenceError as error:
            if stripe_resource_missing(error):
                return None
            raise
    return subscription


def webhook_licence(event):
    """Apply a verified webhook using the same entitlement rules as live checks.

    Gather has no database, so the webhook cannot push a new key to the browser.
    It does drop the cached Stripe status, free device slots on an ended
    subscription, and confirm whether that subscription still grants Plus.
    The browser learns the new status on the next live check.
    """
    kind = str((event or {}).get("type") or "")
    if kind == "checkout.session.completed":
        return None
    if kind not in {
        "customer.subscription.updated",
        "customer.subscription.created",
        "customer.subscription.deleted",
        "invoice.paid",
    }:
        return None
    subscription = webhook_subscription(event)
    if kind == "customer.subscription.deleted" or not subscription_is_active(subscription or {}):
        if subscription:
            release_subscription_devices(subscription)
        return None
    email = ""
    customer = subscription.get("customer")
    if isinstance(customer, dict):
        email = customer.get("email") or ""
    key = mint_from_subscription(subscription, email=email)
    payload = verify_signature(key)
    result = public_licence(payload, key)
    result["reason"] = subscription_entitlement(subscription)["reason"]
    return result


def config_payload():
    return {
        "checkout": checkout_ready(),
        "portal": portal_ready(),
        "signing": signing_ready(),
        "webhook": webhook_ready(),
        "publicKey": public_key_b64(),
        "plan": PLAN,
        "price": "CA$19/year",
        "graceDays": 30,
        "freeClasses": 1,
    }
