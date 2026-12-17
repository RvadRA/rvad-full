# RVAD RetailOS database backups

## Policy

- One encrypted PostgreSQL custom-format backup every day at 02:15 UTC.
- Backups are stored outside the application server in an S3-compatible bucket.
- Objects older than 365 days are deleted by the scheduled workflow.
- Restore is manual only, requires the `retailos-production-restore` GitHub Environment and the exact confirmation phrase `RESTORE PRODUCTION`.
- Before restoring, the workflow creates an encrypted pre-restore backup.
- Device IndexedDB snapshots (including pending offline queue operations) are uploaded to PostgreSQL when the app is online, before queue synchronization. They are included in the daily database dump.

## Required GitHub Actions secrets

Configure these repository secrets before enabling the scheduled workflow:

| Secret | Description |
| --- | --- |
| `RETAILOS_DATABASE_URL` | Production PostgreSQL connection string with backup/restore privileges |
| `BACKUP_S3_ENDPOINT` | S3-compatible endpoint URL (for example an R2 endpoint) |
| `BACKUP_S3_BUCKET` | Private bucket name |
| `BACKUP_S3_ACCESS_KEY_ID` | Bucket access key |
| `BACKUP_S3_SECRET_ACCESS_KEY` | Bucket secret key |
| `BACKUP_S3_REGION` | S3 region (use the provider's required value) |
| `BACKUP_ENCRYPTION_PASSPHRASE` | Long random passphrase used for GPG AES-256 encryption |

Use a dedicated bucket and credentials restricted to listing, uploading, downloading and deleting objects in the `retailos/` prefix. Enable bucket versioning/object lock if supported by the provider. Do not commit credentials to the repository.

Create a GitHub Environment named `retailos-production-restore` and configure required reviewers. The restore job will wait for environment approval.

## Operations

- Scheduled backup: runs daily without manual action after secrets are configured.
- Manual backup: Actions → “RVAD RetailOS encrypted backups” → Run workflow → `backup`.
- Restore: select `restore`, enter the exact S3 object key and type `RESTORE PRODUCTION`. The workflow makes a safety backup first.
- Verify recovery regularly by restoring a selected backup into a separate staging database. A successful upload alone does not prove a backup is restorable.

## Offline device snapshots

The app keeps IndexedDB as the local source of truth. When connected, it uploads a snapshot of local records, notifications and the pending operation queue before sending queued work to the server. If a device is destroyed while it has never reconnected after creating new offline work, those not-yet-uploaded operations cannot exist in a remote backup; keep the device intact until it reconnects and confirms the snapshot upload.

## Important deployment step

Run the Drizzle migration before deploying the app code so the `offline_backup_snapshots` table exists. The app does not silently delete local queue items when snapshot upload fails.


## Telegram owner notifications and on-demand backup

The scheduled daily backup sends the encrypted backup file to the configured owner Telegram chat after upload and verification. If the file is larger than Telegram's upload limit, the bot sends a time-limited (7-day) download link. Failed scheduled/manual backup jobs send a failure notification.

The internal owner bot also supports `/backup`. The command starts the GitHub Actions backup workflow; the bot sends the resulting encrypted file to the owner chat when ready. The workflow must already exist on the repository's default branch (merge this PR before using `/backup`).

Add these additional GitHub Actions repository secrets:
- `TELEGRAM_BOT_TOKEN_INTERNAL` — token of the internal owner bot.
- `OWNER_TELEGRAM_CHAT_ID` — numeric Telegram chat ID of the owner.

Add this server deployment environment variable:
- `GITHUB_BACKUP_DISPATCH_TOKEN` — GitHub fine-grained PAT with Actions: Read and write for this repository. Store only in the server's environment, never in the frontend or Git repository.
- Optional `GITHUB_BACKUP_REPOSITORY` (defaults to `RVadRA/rvad-full`) and `GITHUB_BACKUP_REF` (defaults to `main`).

**Security:** the internal bot no longer auto-registers arbitrary chats as owners. Only the chat ID configured in `OWNER_TELEGRAM_CHAT_ID` or an active employee with an explicitly linked Telegram account and OWNER role can use owner commands. Link the owner's Telegram chat to the OWNER employee record before use.

The Telegram-delivered file is encrypted with `BACKUP_ENCRYPTION_PASSPHRASE`; keep that passphrase in a password manager. Never send the passphrase through the bot.
