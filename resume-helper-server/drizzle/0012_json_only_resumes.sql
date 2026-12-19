ALTER TABLE "resume_versions" DROP CONSTRAINT IF EXISTS "resume_versions_folder_unique";--> statement-breakpoint
ALTER TABLE "resume_versions" DROP COLUMN IF EXISTS "folder";--> statement-breakpoint
ALTER TABLE "resume_versions" DROP COLUMN IF EXISTS "pdf_file_id";--> statement-breakpoint
ALTER TABLE "resume_versions" DROP COLUMN IF EXISTS "docx_file_id";--> statement-breakpoint
DROP TABLE IF EXISTS "files" CASCADE;