CREATE TABLE IF NOT EXISTS "storefront_stock_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "customer_id" text NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "customer_name" text NOT NULL,
  "customer_phone" text NOT NULL,
  "items" jsonb NOT NULL,
  "total_price" integer NOT NULL,
  "order_type" text NOT NULL,
  "delivery_address" text,
  "comment" text,
  "payment_method" text NOT NULL,
  "status" text DEFAULT 'PENDING' NOT NULL,
  "admin_note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "storefront_stock_requests_status_created_idx" ON "storefront_stock_requests" ("status", "created_at");
