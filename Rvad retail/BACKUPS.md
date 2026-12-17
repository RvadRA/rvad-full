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
