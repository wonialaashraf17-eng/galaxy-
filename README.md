# Galaxy

Galaxy is a video-sharing and community application built with Node.js, Express, and PostgreSQL.

## Run locally

1. Install Node.js and PostgreSQL, then create a database.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and a long random `SESSION_SECRET`.
3. Apply the SQL files in order: `server/database/schema.sql`, `server/database/videos.sql`, and `server/database/payments.sql`.
4. Install dependencies with `npm install` and start the app with `npm run dev`.
5. Open `http://localhost:3000`.

## Stripe payments

Payments use Stripe Checkout. The browser never supplies a price or amount; the server only accepts the configured Stripe Price IDs. Configure Stripe in **test mode** first:

- `STRIPE_SECRET_KEY`: Stripe test secret key (`sk_test_...`).
- `STRIPE_WEBHOOK_SECRET`: webhook signing secret (`whsec_...`).
- `STRIPE_SUBSCRIPTION_PRICE_ID`: a recurring Price ID for the creator subscription.
- `STRIPE_TIP_PRICE_ID`: a one-time Price ID for a tip. The amount is fixed by the Stripe Price configuration.
- `PUBLIC_APP_URL`: the exact public site origin used for Checkout return URLs.

Create the products and prices in Stripe Dashboard. To test webhooks locally, use Stripe CLI to forward events to `localhost:3000/api/payments/webhook`, then set the emitted webhook signing secret as `STRIPE_WEBHOOK_SECRET`. Subscribe to Checkout events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`.

### API

- `POST /api/payments/checkout` — requires a signed-in Galaxy session; JSON body is `{ "kind": "creator_subscription" }` or `{ "kind": "tip" }`. Returns a Stripe-hosted `checkout_url`. Browser checkout requests must originate from `PUBLIC_APP_URL`.
- `GET /api/payments/status` — requires a signed-in session and returns only that user's recent payment records.
- `POST /api/payments/webhook` — Stripe-only endpoint. It verifies the raw request body against the webhook signature and processes each event idempotently. Payment records become paid only from a verified webhook, not from the return URL.

Payment endpoints return a configuration error until Stripe credentials and the corresponding Price IDs are configured. Do not put secret keys in frontend code, commit `.env`, or trust client-provided prices. For production, use HTTPS and store credentials in your hosting provider's secret manager.
