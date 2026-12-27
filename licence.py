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
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

PLAN = "plus"
KEY_PREFIX = "GTHR1"
GRACE_SECONDS = 30 * 24 * 3600
YEAR_SECONDS = 365 * 24 * 3600
STRIPE_API = "https://api.stripe.com/v1"
UA = "Gather/2.1"


class LicenceError(Exception):
    def __init__(self, message, status=400, code="invalid"):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code


def env(name, default=""):
    return str(os.environ.get(name, default) or default).strip()


def signing_secret():
    return env("LICENCE_SIGNING_SECRET")


def stripe_secret():
    return env("STRIPE_SECRET_KEY")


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


def mint_licence(*, email, exp, customer="", subscription="", issued_at=None):
    now = int(issued_at if issued_at is not None else time.time())
    payload = {
        "customer": str(customer or ""),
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
        message = ((payload.get("error") or {}).get("message")) or "Stripe could not complete that request."
        raise LicenceError(message, 502, "stripe") from error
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


def subscription_is_active(subscription):
    if not isinstance(subscription, dict):
        return False
    return str(subscription.get("status") or "") in {"active", "trialing"}


def load_subscription(subscription_id):
    if not subscription_id:
        return None
    return stripe_request("GET", f"/subscriptions/{subscription_id}")


def mint_from_subscription(subscription, email=""):
    customer = subscription.get("customer")
    if isinstance(customer, dict):
        email = email or customer.get("email") or ""
        customer = customer.get("id") or ""
    exp = subscription_period_end(subscription) or int(time.time()) + YEAR_SECONDS
    return mint_licence(
        email=email,
        exp=exp,
        customer=str(customer or ""),
        subscription=str(subscription.get("id") or ""),
    )


def checkout_session_licence(session_id):
    session_id = str(session_id or "").strip()
    if not session_id.startswith("cs_"):
        raise LicenceError("That checkout session is not valid.", 400, "invalid")
    session = stripe_request("GET", f"/checkout/sessions/{session_id}", {
        "expand[]": ["subscription", "customer"],
    })
    if session.get("status") != "complete" and session.get("payment_status") not in {"paid", "no_payment_required"}:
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
    key = mint_from_subscription(subscription, email=email)
    payload = verify_signature(key)
    return public_licence(payload, key)


def create_checkout_session(success_url, cancel_url):
    if not checkout_ready():
        raise LicenceError("Gather Plus checkout is not configured on this server yet.", 503, "unconfigured")
    session = stripe_request("POST", "/checkout/sessions", {
        "mode": "subscription",
        "success_url": success_url,
        "cancel_url": cancel_url,
        "line_items[0][price]": stripe_price_id(),
        "line_items[0][quantity]": "1",
        "allow_promotion_codes": "true",
        "billing_address_collection": "auto",
    })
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


def refresh_licence(key, now=None):
    payload = verify_signature(key)
    subscription_id = payload.get("subscription") or ""
    if stripe_secret() and subscription_id:
        try:
            subscription = load_subscription(subscription_id)
        except LicenceError:
            subscription = None
        if subscription_is_active(subscription or {}):
            fresh = mint_from_subscription(subscription, email=payload.get("email") or "")
            fresh_payload = verify_signature(fresh)
            return public_licence(fresh_payload, fresh, now=now)
    return public_licence(payload, key, now=now)


def recover_licence(email):
    address = str(email or "").strip().lower()
    if "@" not in address or len(address) > 254:
        raise LicenceError("Enter the email address used at checkout.", 400, "invalid")
    if not portal_ready():
        raise LicenceError("Licence recovery is not configured on this server yet.", 503, "unconfigured")
    found = stripe_request("GET", "/customers", {"email": address, "limit": "10"})
    customers = found.get("data") or []
    for customer in customers:
        customer_id = customer.get("id") or ""
        if not customer_id:
            continue
        subscriptions = stripe_request("GET", "/subscriptions", {
            "customer": customer_id,
            "status": "all",
            "limit": "10",
        })
        for subscription in subscriptions.get("data") or []:
            if subscription_is_active(subscription):
                key = mint_from_subscription(subscription, email=address)
                payload = verify_signature(key)
                return public_licence(payload, key)
    raise LicenceError("No active Gather Plus subscription was found for that email.", 404, "not_found")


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


def webhook_licence(event):
    """Mint a key from a verified webhook when the event carries a subscription.

    Gather has no database, so the webhook only confirms the event. The browser
    still receives the key from Checkout return or from activating a saved key.
    """
    kind = str((event or {}).get("type") or "")
    data = ((event or {}).get("data") or {}).get("object") or {}
    if kind == "checkout.session.completed":
        session_id = data.get("id") or ""
        if session_id and stripe_secret():
            return checkout_session_licence(session_id)
        return None
    if kind in {"customer.subscription.updated", "customer.subscription.created", "invoice.paid"}:
        subscription = data if data.get("object") == "subscription" else None
        subscription_id = data.get("subscription") if not subscription else data.get("id")
        if isinstance(subscription_id, dict):
            subscription = subscription_id
            subscription_id = subscription.get("id")
        if not subscription and subscription_id and stripe_secret():
            subscription = load_subscription(subscription_id)
        if subscription_is_active(subscription or {}):
            email = ""
            customer = subscription.get("customer")
            if isinstance(customer, dict):
                email = customer.get("email") or ""
            key = mint_from_subscription(subscription, email=email)
            payload = verify_signature(key)
            return public_licence(payload, key)
    return None


def config_payload():
    return {
        "checkout": checkout_ready(),
        "portal": portal_ready(),
        "signing": signing_ready(),
        "webhook": webhook_ready(),
        "publicKey": public_key_b64(),
        "plan": PLAN,
        "price": "CA$20/year",
        "graceDays": 30,
        "freeClasses": 1,
    }
