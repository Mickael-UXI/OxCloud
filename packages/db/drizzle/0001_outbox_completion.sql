ALTER TABLE "outbox_events" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
UPDATE "outbox_events" SET "completed_at" = "published_at" WHERE "published_at" IS NOT NULL;
