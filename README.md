# Galaxy

Galaxy is a video-sharing and community application built with Node.js, Express, and PostgreSQL.

## Run locally

1. Install Node.js and PostgreSQL, then create a database.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and a long random `SESSION_SECRET`.
3. Apply the SQL files in order: `server/database/schema.sql`, `server/database/videos.sql`, `server/database/video_bookmarks.sql`, `server/database/notifications.sql`, and `server/database/payments.sql`.
4. Install dependencies with `npm install` and start the app with `npm run dev`.
5. Open `http://localhost:3000`.

## Cloudinary media storage

Video feed uploads and private Galaxy Chats attachments (photos, videos, audio, and files) are stored in Cloudinary. Configure these environment variables in `.env` or your hosting provider's secret manager:

- `CLOUDINARY_CLOUD_NAME`
- `CLOUDINARY_API_KEY`
- `CLOUDINARY_API_SECRET`

Chat attachments are uploaded as `authenticated` assets under `galaxy/chat-media` and served only after Galaxy verifies conversation membership.

## Stripe subscriptions

Galaxy uses Stripe-hosted Checkout for recurring subscriptions only. The browser never supplies a price or amount; the server uses the configured recurring Stripe Price ID. Configure Stripe in **test mode** first:

- `STRIPE_SECRET_KEY`: Stripe test secret key (`sk_test_...`).
- `STRIPE_WEBHOOK_SECRET`: webhook signing secret (`whsec_...`).
- `STRIPE_SUBSCRIPTION_PRICE_ID`: a recurring Price ID configured in Stripe Dashboard.
- `PUBLIC_APP_URL`: the exact public site origin used for Checkout return URLs.

Create a recurring product and price in Stripe Dashboard. To test webhooks locally, use Stripe CLI to forward events to `localhost:3000/api/payments/webhook`, then set the emitted webhook signing secret as `STRIPE_WEBHOOK_SECRET`. Subscribe to Checkout events (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`) and subscription lifecycle events (`customer.subscription.updated`, `customer.subscription.deleted`).

### API

- `POST /api/payments/checkout` — requires a signed-in Galaxy session. Returns a Stripe-hosted `checkout_url` for the configured recurring subscription.
- `GET /api/payments/status` — requires a signed-in session and returns only that user's recent subscription records.
- `POST /api/payments/webhook` — Stripe-only endpoint. It verifies the raw request body against the webhook signature and processes each event idempotently. Subscription state changes only from verified webhook events, not from the browser return URL.

Payment endpoints remain unavailable until Stripe credentials and the subscription Price ID are configured. Do not put secret keys in frontend code, commit `.env`, or trust client-provided prices. For production, use HTTPS and store credentials in your hosting provider's secret manager.
