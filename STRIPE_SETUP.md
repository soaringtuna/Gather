# Gather Plus Stripe setup

Gather Plus is a CA$19/year subscription for unlimited classes. One class stays free with all features unlocked. Gather has no database: after Checkout, the server mints a signed licence key that the browser stores in `localStorage`.

Payments are separate from Google Sign-In and Drive sync.

## Render environment variables

Set these on the Gather web service:

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe secret key (`sk_live_...` or `sk_test_...`) |
| `STRIPE_PRICE_ID` | Recurring Price ID for CA$19 CAD / year (`price_...`) |
| `STRIPE_WEBHOOK_SECRET` | Webhook signing secret (`whsec_...`) |
| `LICENCE_SIGNING_SECRET` | Long random string used to sign licence keys. Keep it stable; changing it invalidates existing keys. |
| `APP_BASE_URL` | Public site URL with no trailing slash, for example `https://www.gather-ed.ca` |

`PUBLIC_URL` is already used for Google OAuth. If `APP_BASE_URL` is empty, Gather falls back to `PUBLIC_URL` or the request host.

Until `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, and `LICENCE_SIGNING_SECRET` are set, checkout returns a clear “not configured” message and the free 1-class app still works.

## Stripe Dashboard steps

1. Create a Product named **Gather Plus**.
2. Add a recurring Price: **19.00 CAD**, billing period **Yearly**. Copy the Price ID into `STRIPE_PRICE_ID`. The Stripe Price must be 19.00 CAD yearly.
3. Gather Checkout disables Managed Payments in code on every session (`managed_payments[enabled]=false`). Leave Stripe Tax and Managed Payments unused; Gather is a small-supplier Checkout integration.
4. Enable the Customer Portal (Settings → Billing → Customer portal) so teachers can update a card or cancel.
5. Add a webhook endpoint:
   - URL: `https://www.gather-ed.ca/api/stripe/webhook` (use the real `APP_BASE_URL`)
   - Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`
   - Copy the signing secret into `STRIPE_WEBHOOK_SECRET`
6. In Checkout settings, keep cards enabled. Gather Checkout already allows promotion codes, and a 100%-off code can finish without a card.
7. Deploy or restart the Render service after saving the environment variables.

## Free Gather Plus with a 100%-off promo code

Use this to give yourself or selected teachers Gather Plus at no charge.

1. In Stripe Dashboard, open **Product catalog → Coupons** and create a coupon:
   - Type: **Percentage discount**
   - Percent off: **100%**
   - Duration: **Once** or **Repeating** for 12 months if the free year should end, or **Forever** if access should stay free
   - Optional: limit the coupon to the Gather Plus product
2. Open the coupon and add a **Promotion code**, for example `TEACHERFREE`. Set a redemption limit if only a few people should use it.
3. The teacher opens Gather Plus Checkout, enters the promotion code, and finishes Checkout. A $0 session returns `payment_status: no_payment_required`, and Gather still mints the licence key.
4. After a 1-year 100%-off coupon ends, Stripe charges the card on file if one was collected. A forever coupon keeps the subscription at $0.

## What the teacher sees

- Free use: 1 class, all features.
- A second class opens the Gather Plus dialog with Stripe Checkout and a licence-key field.
- After Checkout, Gather activates Plus in that browser and shows a copyable licence key.
- Setup → Settings → Gather Plus Subscription shows status, expiry, the key, Subscribe, Manage Subscription, Find Licence by checkout email, and the active device list.
- When Gather Plus is not active, the app chrome shows a Free plan badge. If extra classes are locked, a persistent banner names how many classes are read-only and offers Subscribe or Enter a Key. Removing a subscription key shows the same Free plan notice immediately.
- While the app is online, Gather checks the live Stripe subscription on load, when the tab becomes visible or focused, when the browser comes back online, and about every 20 minutes. Checks are throttled to at most once a minute, and the server caches each Stripe subscription lookup for 45 seconds. Webhooks clear that cache.
- If Stripe says the subscription is canceled, incomplete, incomplete_expired, unpaid, paused, deleted, or the key is from the other Stripe mode, Gather downgrades immediately with no offline grace and shows the Free plan notice. A subscription set to cancel at period end stays active until Stripe ends it. `past_due` stays active until the current period end plus 7 days while Stripe retries the card, then downgrades. `unpaid` downgrades immediately.
- If the server or Stripe cannot be reached, Gather keeps the current status and the existing 30-day offline grace. A network failure never downgrades the plan.
- Entering a new key replaces the old one: Gather validates the new key live, registers this device on the new subscription, drops the old key, and tries to free the old device slot. Find Licence by email returns the current active subscription, not a cancelled one.
- A Gather Plus subscription can be active on up to 5 devices. Device slots are stored in the Stripe subscription metadata (`gather_dev_1` … `gather_dev_5`). Teachers can deactivate a lost or unused device from Settings. Cancelled subscriptions release those slots so they cannot block a later subscription.
- If a licence expires past the 30-day grace period, the first class stays editable. Extra classes stay readable and exportable, and are read-only until Gather Plus is renewed. Deleting extra classes down to 1 makes the remaining class fully editable again.

## Local check

```bash
export LICENCE_SIGNING_SECRET=dev-only-secret
python3 serve.py
python3 -m unittest tests.test_licence -v
node tests/test_licence_client.mjs
```

Use Stripe test keys while trying Checkout. The webhook needs the Stripe CLI or a public HTTPS URL.
