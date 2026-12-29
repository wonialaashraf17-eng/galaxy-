# Galaxy release smoke tests

Run these checks after each Render deployment.

## Automated health check

With Node.js 18 or newer:

```sh
GALAXY_BASE_URL=https://galaxy-i262.onrender.com npm run smoke:health
```

The script checks:
- `GET /api/health`: the web process is responding.
- `GET /api/health/ready`: the API can reach PostgreSQL/Neon.

It prints response times and request IDs and exits non-zero if either check fails. It does not require credentials and never prints environment variables.

## Manual release checklist

- [ ] Sign in and sign out.
- [ ] Open a chat and send/receive a message.
- [ ] Load the social feed and open a profile.
- [ ] Play a video on mobile data and Wi-Fi.
- [ ] Upload a small test video and confirm it publishes once.
- [ ] Open Galaxy AI and verify a streamed answer completes.
- [ ] Open the admin health dashboard.
- [ ] Confirm a recent encrypted database backup exists.
- [ ] Verify a backup can be restored to an isolated test database before relying on it for recovery.

## Safety notes

- Never paste database URLs, API keys, session cookies, or backup private keys into issue reports.
- A passing health check proves only basic process and database readiness; it does not prove every feature works.
- Record test date, app commit, device/network, failures, and the associated request ID when reporting a problem.
