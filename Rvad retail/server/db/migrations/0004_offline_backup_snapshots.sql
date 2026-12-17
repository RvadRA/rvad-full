CREATE TABLE IF NOT EXISTS "offline_backup_snapshots" (
  "id" text PRIMARY KEY NOT NULL,
  "employee_id" text NOT NULL,
  "device_id" text NOT NULL,
  "snapshot" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offline_backup_snapshots_updated_at_idx" ON "offline_backup_snapshots" ("updated_at");
