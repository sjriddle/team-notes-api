ALTER TYPE "public"."team_role" ADD VALUE 'viewer';--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "personal_for_user_id" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_personal_for_user_id_users_id_fk" FOREIGN KEY ("personal_for_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_personal_for_user_id_unique" UNIQUE("personal_for_user_id");--> statement-breakpoint
-- Backfill: give every existing user the personal team that new users get at registration.
WITH created AS (
	INSERT INTO "teams" ("name", "personal_for_user_id")
	SELECT 'Personal', u."id" FROM "users" u
	WHERE NOT EXISTS (SELECT 1 FROM "teams" t WHERE t."personal_for_user_id" = u."id")
	RETURNING "id", "personal_for_user_id"
)
INSERT INTO "memberships" ("team_id", "user_id", "role")
SELECT "id", "personal_for_user_id", 'admin' FROM created;
