// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The baseline schema: 16 tables (15 application tables and `auth_user`, which holds the one account's user
// and its password hash). Fresh databases only: there is no upgrade path into it. Ids named `char(32)` hold a
// UUID as 32 hex digits. Foreign keys are deferred (checked at commit) and enforced (PRAGMA foreign_keys=ON).
export const BASELINE_SQL = `
CREATE TABLE "accounts_localaccount" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "slot" smallint unsigned NOT NULL UNIQUE CHECK ("slot" >= 0),
  "password_protected" bool NOT NULL,
  "recovery_hash" varchar(256) NOT NULL,
  "failed_attempts" integer unsigned NOT NULL CHECK ("failed_attempts" >= 0),
  "locked_until" datetime NULL,
  "idle_minutes" smallint unsigned NOT NULL CHECK ("idle_minutes" >= 0),
  "generation" integer unsigned NOT NULL CHECK ("generation" >= 0),
  "created_at" datetime NOT NULL,
  "user_id" integer NOT NULL UNIQUE REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "local_account_single_slot" CHECK ("slot" = 1)
);

CREATE TABLE "accounts_localsession" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "token_sha256" varchar(64) NOT NULL UNIQUE,
  "created_at" datetime NOT NULL,
  "last_activity" datetime NOT NULL,
  "expires_at" datetime NOT NULL,
  "account_id" bigint NOT NULL REFERENCES "accounts_localaccount" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "accounts_localsession_account_id_9aff27b1" ON "accounts_localsession" ("account_id");

CREATE TABLE "accounts_organization" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" varchar(255) NOT NULL,
  "slug" varchar(255) NOT NULL UNIQUE,
  "is_active" bool NOT NULL,
  "created_at" datetime NOT NULL
);

CREATE TABLE "accounts_organizationmembership" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "role" varchar(10) NOT NULL,
  "joined_at" datetime NOT NULL,
  "organization_id" bigint NOT NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED,
  "user_id" integer NOT NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "unique_user_org_membership" UNIQUE ("user_id", "organization_id")
);
CREATE INDEX "accounts_organizationmembership_organization_id_c57f0637" ON "accounts_organizationmembership" ("organization_id");
CREATE INDEX "accounts_organizationmembership_user_id_8cbb5f64" ON "accounts_organizationmembership" ("user_id");

CREATE TABLE "auth_user" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "password" varchar(128) NOT NULL,
  "last_login" datetime NULL,
  "is_superuser" bool NOT NULL,
  "username" varchar(150) NOT NULL UNIQUE,
  "last_name" varchar(150) NOT NULL,
  "email" varchar(254) NOT NULL,
  "is_staff" bool NOT NULL,
  "is_active" bool NOT NULL,
  "date_joined" datetime NOT NULL,
  "first_name" varchar(150) NOT NULL
);

CREATE TABLE "batches_batch" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "name" varchar(255) NOT NULL,
  "description" text NOT NULL,
  "image_count" integer unsigned NOT NULL CHECK ("image_count" >= 0),
  "created_at" datetime NOT NULL,
  "updated_at" datetime NOT NULL,
  "created_by_id" integer NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED,
  "organization_id" bigint NOT NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "batches_batch_created_by_id_932d1662" ON "batches_batch" ("created_by_id");
CREATE INDEX "batches_batch_organization_id_60369760" ON "batches_batch" ("organization_id");
CREATE INDEX "idx_batch_org_created" ON "batches_batch" ("organization_id", "created_at" DESC);

CREATE TABLE "batches_batchimage" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "order" integer unsigned NOT NULL CHECK ("order" >= 0),
  "added_at" datetime NOT NULL,
  "batch_id" char(32) NOT NULL REFERENCES "batches_batch" ("id") DEFERRABLE INITIALLY DEFERRED,
  "image_id" char(32) NOT NULL REFERENCES "images_image" ("id") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "unique_batch_image" UNIQUE ("batch_id", "image_id")
);
CREATE INDEX "batches_batchimage_batch_id_45095821" ON "batches_batchimage" ("batch_id");
CREATE INDEX "batches_batchimage_image_id_25742600" ON "batches_batchimage" ("image_id");

CREATE TABLE "images_folder" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "name" varchar(255) NOT NULL,
  "created_at" datetime NOT NULL,
  "updated_at" datetime NOT NULL,
  "created_by_id" integer NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED,
  "organization_id" bigint NOT NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED,
  "parent_id" char(32) NULL REFERENCES "images_folder" ("id") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "unique_folder_name_in_parent" UNIQUE ("organization_id", "parent_id", "name")
);
CREATE INDEX "idx_folder_org_parent" ON "images_folder" ("organization_id", "parent_id");
CREATE INDEX "images_folder_created_by_id_754298af" ON "images_folder" ("created_by_id");
CREATE INDEX "images_folder_organization_id_6ca7b703" ON "images_folder" ("organization_id");
CREATE INDEX "images_folder_parent_id_6df30c54" ON "images_folder" ("parent_id");

CREATE TABLE "images_image" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "file" varchar(500) NOT NULL,
  "filename" varchar(255) NOT NULL,
  "content_type" varchar(100) NOT NULL,
  "file_size" bigint unsigned NOT NULL CHECK ("file_size" >= 0),
  "content_hash" varchar(64) NOT NULL,
  "width" integer unsigned NULL CHECK ("width" >= 0),
  "height" integer unsigned NULL CHECK ("height" >= 0),
  "ai_detection_score" real NULL,
  "ai_detection_engine" varchar(100) NOT NULL,
  "ai_score_updated_at" datetime NULL,
  "ai_score_details" text NOT NULL CHECK ((JSON_VALID("ai_score_details") OR "ai_score_details" IS NULL)),
  "exif_data" text NOT NULL CHECK ((JSON_VALID("exif_data") OR "exif_data" IS NULL)),
  "notes" text NOT NULL,
  "is_deleted" bool NOT NULL,
  "deleted_at" datetime NULL,
  "created_at" datetime NOT NULL,
  "folder_id" char(32) NULL REFERENCES "images_folder" ("id") DEFERRABLE INITIALLY DEFERRED,
  "organization_id" bigint NOT NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED,
  "uploaded_by_id" integer NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "idx_image_org_ai_score" ON "images_image" ("organization_id", "ai_detection_score");
CREATE INDEX "idx_image_org_created" ON "images_image" ("organization_id", "created_at" DESC);
CREATE INDEX "images_image_content_hash_c432c845" ON "images_image" ("content_hash");
CREATE INDEX "images_image_folder_id_4ee2af18" ON "images_image" ("folder_id");
CREATE INDEX "images_image_is_deleted_8a23ee17" ON "images_image" ("is_deleted");
CREATE INDEX "images_image_organization_id_02756249" ON "images_image" ("organization_id");
CREATE INDEX "images_image_uploaded_by_id_7e8eae3a" ON "images_image" ("uploaded_by_id");

CREATE TABLE "images_image_tags" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "image_id" char(32) NOT NULL REFERENCES "images_image" ("id") DEFERRABLE INITIALLY DEFERRED,
  "tag_id" bigint NOT NULL REFERENCES "images_tag" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "images_image_tags_image_id_82763d4a" ON "images_image_tags" ("image_id");
CREATE UNIQUE INDEX "images_image_tags_image_id_tag_id_c8f35513_uniq" ON "images_image_tags" ("image_id", "tag_id");
CREATE INDEX "images_image_tags_tag_id_0fedf5a6" ON "images_image_tags" ("tag_id");

CREATE TABLE "images_outputimage" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "kind" varchar(10) NOT NULL,
  "file" varchar(500) NOT NULL,
  "preset_label" varchar(255) NOT NULL,
  "format" varchar(20) NOT NULL,
  "width" integer unsigned NOT NULL CHECK ("width" >= 0),
  "height" integer unsigned NOT NULL CHECK ("height" >= 0),
  "file_size" bigint unsigned NOT NULL CHECK ("file_size" >= 0),
  "quality" smallint unsigned NULL CHECK ("quality" >= 0),
  "ai_detection_score" real NULL,
  "ai_detection_engine" varchar(100) NOT NULL,
  "ai_score_details" text NOT NULL CHECK ((JSON_VALID("ai_score_details") OR "ai_score_details" IS NULL)),
  "quality_metrics" text NOT NULL CHECK ((JSON_VALID("quality_metrics") OR "quality_metrics" IS NULL)),
  "exif_data" text NOT NULL CHECK ((JSON_VALID("exif_data") OR "exif_data" IS NULL)),
  "created_at" datetime NOT NULL,
  "job_id" char(32) NULL REFERENCES "processing_processingjob" ("id") DEFERRABLE INITIALLY DEFERRED,
  "source_id" char(32) NOT NULL REFERENCES "images_image" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "images_outputimage_job_id_9133ca02" ON "images_outputimage" ("job_id");
CREATE INDEX "images_outputimage_source_id_d4bc5e55" ON "images_outputimage" ("source_id");

CREATE TABLE "images_tag" (
  "id" integer NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" varchar(100) NOT NULL,
  "color" varchar(7) NOT NULL,
  "organization_id" bigint NOT NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "unique_org_tag_name" UNIQUE ("organization_id", "name")
);
CREATE INDEX "images_tag_organization_id_a7757810" ON "images_tag" ("organization_id");

CREATE TABLE "processing_processinghistory" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "operation" varchar(100) NOT NULL,
  "parameters" text NOT NULL CHECK ((JSON_VALID("parameters") OR "parameters" IS NULL)),
  "status" varchar(10) NOT NULL,
  "error_message" text NOT NULL,
  "duration_ms" integer unsigned NULL CHECK ("duration_ms" >= 0),
  "created_at" datetime NOT NULL,
  "image_id" char(32) NOT NULL REFERENCES "images_image" ("id") DEFERRABLE INITIALLY DEFERRED,
  "output_id" char(32) NULL REFERENCES "images_outputimage" ("id") DEFERRABLE INITIALLY DEFERRED,
  "job_id" char(32) NULL REFERENCES "processing_processingjob" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "idx_history_image_created" ON "processing_processinghistory" ("image_id", "created_at" DESC);
CREATE INDEX "processing_processinghistory_image_id_fa7f0bbe" ON "processing_processinghistory" ("image_id");
CREATE INDEX "processing_processinghistory_job_id_9cd094ed" ON "processing_processinghistory" ("job_id");
CREATE INDEX "processing_processinghistory_output_id_97c9b31e" ON "processing_processinghistory" ("output_id");

CREATE TABLE "processing_processingjob" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "name" varchar(255) NOT NULL,
  "options_snapshot" text NOT NULL CHECK ((JSON_VALID("options_snapshot") OR "options_snapshot" IS NULL)),
  "status" varchar(10) NOT NULL,
  "total_images" integer unsigned NOT NULL CHECK ("total_images" >= 0),
  "completed_images" integer unsigned NOT NULL CHECK ("completed_images" >= 0),
  "failed_images" integer unsigned NOT NULL CHECK ("failed_images" >= 0),
  "error_summary" text NOT NULL CHECK ((JSON_VALID("error_summary") OR "error_summary" IS NULL)),
  "started_at" datetime NULL,
  "completed_at" datetime NULL,
  "created_at" datetime NOT NULL,
  "stage" varchar(200) NOT NULL DEFAULT '',
  "image_progress" real NOT NULL DEFAULT 0,
  "image_eta_seconds" integer unsigned NULL CHECK ("image_eta_seconds" >= 0),
  "batch_id" char(32) NULL REFERENCES "batches_batch" ("id") DEFERRABLE INITIALLY DEFERRED,
  "created_by_id" integer NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED,
  "organization_id" bigint NOT NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED,
  "preset_id" char(32) NULL REFERENCES "processing_processingpreset" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "idx_job_active_status" ON "processing_processingjob" ("status") WHERE "status" IN ('pending', 'running');
CREATE INDEX "idx_job_batch_status" ON "processing_processingjob" ("batch_id", "status");
CREATE INDEX "processing_processingjob_batch_id_b4c13acf" ON "processing_processingjob" ("batch_id");
CREATE INDEX "processing_processingjob_created_by_id_8960c637" ON "processing_processingjob" ("created_by_id");
CREATE INDEX "processing_processingjob_organization_id_433b3fb3" ON "processing_processingjob" ("organization_id");
CREATE INDEX "processing_processingjob_preset_id_6fa1738b" ON "processing_processingjob" ("preset_id");
CREATE INDEX "processing_processingjob_status_14fd4b72" ON "processing_processingjob" ("status");

CREATE TABLE "processing_processingpreset" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "name" varchar(255) NOT NULL,
  "is_system" bool NOT NULL,
  "category" varchar(20) NOT NULL,
  "platform" varchar(30) NOT NULL,
  "target_width" integer unsigned NULL CHECK ("target_width" >= 0),
  "target_height" integer unsigned NULL CHECK ("target_height" >= 0),
  "output_format" varchar(20) NOT NULL,
  "quality" smallint unsigned NOT NULL CHECK ("quality" >= 0),
  "resize_mode" varchar(10) NOT NULL,
  "resampling" varchar(10) NOT NULL,
  "crop_mode" varchar(15) NOT NULL,
  "crop_aspect_ratio" varchar(9) NOT NULL,
  "auto_orient" bool NOT NULL,
  "rotation_fixed" varchar(5) NOT NULL,
  "rotation_angle" real NULL,
  "rotation_expand" bool NOT NULL,
  "rotation_fill_color" text NOT NULL CHECK ((JSON_VALID("rotation_fill_color") OR "rotation_fill_color" IS NULL)),
  "flip_horizontal" bool NOT NULL,
  "flip_vertical" bool NOT NULL,
  "deskew" bool NOT NULL,
  "brightness" real NULL,
  "contrast_adjust" real NULL,
  "exposure_ev" real NULL,
  "gamma" real NULL,
  "shadows" real NULL,
  "highlights" real NULL,
  "auto_levels" bool NOT NULL,
  "auto_contrast" bool NOT NULL,
  "auto_white_balance" bool NOT NULL,
  "histogram_equalization" bool NOT NULL,
  "tone_curve_preset" varchar(30) NOT NULL,
  "saturation_adjust" real NULL,
  "vibrance" real NULL,
  "color_temperature" real NULL,
  "tint_adjust" real NULL,
  "color_profile" varchar(20) NOT NULL,
  "sharpen_amount" real NULL,
  "sharpen_radius" real NULL,
  "sharpen_threshold" integer NULL,
  "clarity" real NULL,
  "denoise_method" varchar(20) NOT NULL,
  "denoise_strength" real NULL,
  "dehaze" bool NOT NULL,
  "dehaze_strength" real NULL,
  "lens_ca_removal" bool NOT NULL,
  "lens_ca_strength" real NULL,
  "lens_vignette_correction" bool NOT NULL,
  "lens_vignette_strength" real NULL,
  "lens_distortion_correction" bool NOT NULL,
  "lens_distortion_k1" real NULL,
  "lens_distortion_k2" real NULL,
  "purple_fringe_removal" bool NOT NULL,
  "purple_fringe_strength" real NULL,
  "despeckle" bool NOT NULL,
  "despeckle_strength" real NULL,
  "dust_scratch_removal" bool NOT NULL,
  "dust_scratch_radius" integer NULL,
  "dust_scratch_threshold" integer NULL,
  "moire_removal" bool NOT NULL,
  "moire_strength" real NULL,
  "descreen" bool NOT NULL,
  "descreen_strength" real NULL,
  "auto_trim" bool NOT NULL,
  "auto_trim_fuzz" integer NULL,
  "remove_color_cast" bool NOT NULL,
  "color_cast_target" varchar(10) NOT NULL,
  "restore_faded" bool NOT NULL,
  "restore_faded_strength" real NULL,
  "binarize" bool NOT NULL,
  "binarize_method" varchar(20) NOT NULL,
  "binarize_block_size" integer NULL,
  "invert_negative" bool NOT NULL,
  "watermark_text" varchar(200) NOT NULL,
  "watermark_position" varchar(20) NOT NULL,
  "watermark_opacity" real NULL,
  "watermark_color" varchar(7) NOT NULL,
  "border_width" integer NULL,
  "border_color" varchar(7) NOT NULL,
  "aspect_ratio_pad" varchar(10) NOT NULL,
  "aspect_ratio_pad_color" varchar(7) NOT NULL,
  "circle_crop" bool NOT NULL,
  "circle_crop_background" varchar(7) NOT NULL,
  "dpi" integer NULL,
  "background_removal" bool NOT NULL,
  "background_replacement" bool NOT NULL,
  "background_color" varchar(7) NOT NULL,
  "background_blur_radius" integer NULL,
  "film_grain" bool NOT NULL,
  "film_grain_intensity" real NULL,
  "film_grain_size" real NULL,
  "film_grain_color" bool NOT NULL,
  "red_eye_removal" bool NOT NULL,
  "deconvolution_sharpen" bool NOT NULL,
  "deconvolution_sigma" real NULL,
  "deconvolution_method" varchar(10) NOT NULL,
  "content_dewarp" bool NOT NULL,
  "content_dewarp_strength" real NULL,
  "optimize_file_size" bool NOT NULL,
  "optimize_target_bytes" integer NULL,
  "upscale_scale" integer NULL,
  "quality_validation" bool NOT NULL,
  "quality_min_ssim" real NULL,
  "quality_min_psnr" real NULL,
  "created_at" datetime NOT NULL,
  "updated_at" datetime NOT NULL,
  "organization_id" bigint NULL REFERENCES "accounts_organization" ("id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "processing_processingpreset_organization_id_8306736a" ON "processing_processingpreset" ("organization_id");

CREATE TABLE "taskqueue_queuedtask" (
  "id" char(32) NOT NULL PRIMARY KEY,
  "name" varchar(200) NOT NULL,
  "queue" varchar(20) NOT NULL,
  "args" text NOT NULL CHECK ((JSON_VALID("args") OR "args" IS NULL)),
  "kwargs" text NOT NULL CHECK ((JSON_VALID("kwargs") OR "kwargs" IS NULL)),
  "status" varchar(10) NOT NULL,
  "run_at" datetime NOT NULL,
  "soft_time_limit" integer unsigned NOT NULL CHECK ("soft_time_limit" >= 0),
  "time_limit" integer unsigned NOT NULL CHECK ("time_limit" >= 0),
  "retries" integer unsigned NOT NULL CHECK ("retries" >= 0),
  "crashes" integer unsigned NOT NULL CHECK ("crashes" >= 0),
  "kill_reason" varchar(10) NOT NULL,
  "group" char(32) NULL,
  "callback" text NULL CHECK ((JSON_VALID("callback") OR "callback" IS NULL)),
  "result" text NULL CHECK ((JSON_VALID("result") OR "result" IS NULL)),
  "created_at" datetime NOT NULL,
  "started_at" datetime NULL,
  "finished_at" datetime NULL,
  "cancel_requested_at" datetime NULL
);
CREATE INDEX "taskqueue_q_group_f8cb1c_idx" ON "taskqueue_queuedtask" ("group", "status");
CREATE INDEX "taskqueue_q_status_5e368d_idx" ON "taskqueue_queuedtask" ("status", "queue", "run_at");

`;
