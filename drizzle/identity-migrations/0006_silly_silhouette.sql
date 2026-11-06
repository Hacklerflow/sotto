ALTER TABLE "invitations" ADD COLUMN "name" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "invitations" ALTER COLUMN "name" DROP DEFAULT;
