# Initial Owner Setup

This one-time setup creates the first OWNER employee in the PostgreSQL database.

## Before deploying

In the Render service that runs the RetailOS Node.js backend, add these environment variables:

- `DATABASE_URL`: Neon PostgreSQL connection string.
- `JWT_SECRET`: a strong random secret of at least 32 characters.
- `OWNER_SETUP_SECRET`: a separate strong random secret of at least 32 characters.

Generate both secrets with a password manager or a cryptographically secure random generator. Do not reuse the database password, Telegram bot token, or the two secrets. Never put either secret in frontend environment variables, source control, screenshots, or chat messages.

Save the variables and wait for Render to finish redeploying.

## Create the first owner

1. Open the RetailOS application served by the Render backend.
2. If the employees table has no OWNER, the application displays the initial owner setup page.
3. Enter the owner's name, phone number, a four-digit PIN twice, and the `OWNER_SETUP_SECRET` value from Render.
4. Submit once. The server hashes the PIN with bcrypt and creates an ACTIVE OWNER in a database transaction.
5. The server returns an eight-hour JWT and the app signs the new owner in.

The four-digit PIN is retained for compatibility with the existing employee login keypad. Use a PIN that is not easy to guess and do not reuse a bank or device PIN.

## One-time protection

- `GET /api/auth/setup/status` reports whether an OWNER exists and whether the required server secrets are configured.
- `POST /api/auth/setup/owner` requires the setup secret.
- The server compares the setup secret in constant time.
- A PostgreSQL advisory transaction lock serializes setup requests.
- The server checks for an existing OWNER again inside the transaction. Once an OWNER exists, registration returns HTTP 409 and cannot be repeated.
- The setup key is never stored in the database.

The in-memory request throttle limits repeated attempts per server process. For multi-instance deployments, add a shared rate limiter at the proxy or Redis layer.

## After setup

1. Confirm the owner can sign in and open the dashboard.
2. Remove `OWNER_SETUP_SECRET` from the Render environment and redeploy. The setup endpoint will remain closed because the OWNER exists; removing the secret is additional hardening.
3. Keep `JWT_SECRET` configured. Do not remove or rotate it without planning to invalidate existing sessions.
4. Add other employees from the OWNER account. Set a unique PIN for each employee; do not rely on any default PIN.

## Recovery

If the setup key is lost before the first OWNER is created, replace `OWNER_SETUP_SECRET` in Render with a new random value and use that value on the setup page. If an OWNER already exists, use the normal employee management and recovery process; the one-time setup endpoint will not create another owner.
