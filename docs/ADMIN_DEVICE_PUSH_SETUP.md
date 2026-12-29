# Galaxy administrator device push setup

The Control Centre uses standards-based Web Push. The API sends alerts through the
browser push service; the private VAPID key must only be stored in the Render
API environment and must never be committed.

## Generate a VAPID key pair

From the backend repository root, with dependencies installed, run:

```bash
npx web-push generate-vapid-keys
```

Copy the generated public and private keys into the **Galaxy API** Render service
environment:

- `VAPID_PUBLIC_KEY` = generated public key
- `VAPID_PRIVATE_KEY` = generated private key
- `VAPID_SUBJECT` = `mailto:your-admin-email@example.com`

Keep the private key secret. Do not put it in the Control Centre repository or
in browser code. Restart/redeploy the API after adding the variables.

## Enable on a phone

1. Open the Galaxy Control Centre in Chrome over HTTPS and sign in.
2. Open Technical Monitoring.
3. In Device push notifications, tap **Enable on this device** and allow browser notifications.
4. Tap **Send test notification** and confirm it appears in the phone notification tray.
5. Choose whether warning and critical alerts should be delivered.

The API checks alert transitions every 60 seconds while the service process is
running. The same ongoing incident is sent once, rather than every minute.
A resolved alert can notify again if it becomes active later.

Browser push works while the dashboard is closed, provided the browser/OS allows
background notifications and the API worker is running. If the Render API service
sleeps when idle, use an always-on instance or a separate scheduled worker for
continuous monitoring.
