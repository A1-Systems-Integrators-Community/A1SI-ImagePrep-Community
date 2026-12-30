// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Row types for every table in the baseline, in Kysely's shape: `Generated` for AUTOINCREMENT keys.
// SQLite has no boolean or date type: a bool is 0 or 1 and a datetime is text (`toDbDate`).
import type { Generated } from 'kysely';

export interface AccountsLocalaccountTable {
  id: Generated<number>;
  slot: number;
  password_protected: number;
  recovery_hash: string;
  failed_attempts: number;
  locked_until: string | null;
  idle_minutes: number;
  generation: number;
  created_at: string;
  user_id: number;
}

export interface AccountsLocalsessionTable {
  id: Generated<number>;
  token_sha256: string;
  created_at: string;
  last_activity: string;
  expires_at: string;
  account_id: number;
}

export interface AccountsOrganizationTable {
  id: Generated<number>;
  name: string;
  slug: string;
  is_active: number;
  created_at: string;
}

export interface AccountsOrganizationmembershipTable {
  id: Generated<number>;
  role: string;
  joined_at: string;
  organization_id: number;
  user_id: number;
}

export interface AuthUserTable {
  id: Generated<number>;
  password: string;
  last_login: string | null;
  is_superuser: number;
  username: string;
  last_name: string;
  email: string;
  is_staff: number;
  is_active: number;
  date_joined: string;
  first_name: string;
}

export interface BatchesBatchTable {
  id: string;
  name: string;
  description: string;
  image_count: number;
  created_at: string;
  updated_at: string;
  created_by_id: number | null;
  organization_id: number;
}

export interface BatchesBatchimageTable {
  id: Generated<number>;
  order: number;
  added_at: string;
  batch_id: string;
  image_id: string;
}

export interface ImagesFolderTable {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  created_by_id: number | null;
  organization_id: number;
  parent_id: string | null;
}

export interface ImagesImageTable {
  id: string;
  file: string;
  filename: string;
  content_type: string;
  file_size: number;
  content_hash: string;
  width: number | null;
  height: number | null;
  ai_detection_score: number | null;
  ai_detection_engine: string;
  ai_score_updated_at: string | null;
  ai_score_details: string;
  exif_data: string;
  notes: string;
  is_deleted: number;
  deleted_at: string | null;
  created_at: string;
  folder_id: string | null;
  organization_id: number;
  uploaded_by_id: number | null;
}

export interface ImagesImageTagsTable {
  id: Generated<number>;
  image_id: string;
  tag_id: number;
}

export interface ImagesOutputimageTable {
  id: string;
  kind: string;
  file: string;
  preset_label: string;
  format: string;
  width: number;
  height: number;
  file_size: number;
  quality: number | null;
  ai_detection_score: number | null;
  ai_detection_engine: string;
  ai_score_details: string;
  quality_metrics: string;
  exif_data: string;
  created_at: string;
  job_id: string | null;
  source_id: string;
}

export interface ImagesTagTable {
  id: Generated<number>;
  name: string;
  color: string;
  organization_id: number;
}

export interface ProcessingProcessinghistoryTable {
  id: string;
  operation: string;
  parameters: string;
  status: string;
  error_message: string;
  duration_ms: number | null;
  created_at: string;
  image_id: string;
  output_id: string | null;
  job_id: string | null;
}

export interface ProcessingProcessingjobTable {
  id: string;
  name: string;
  options_snapshot: string;
  status: string;
  total_images: number;
  completed_images: number;
  failed_images: number;
  error_summary: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  stage: Generated<string>;
  image_progress: Generated<number>;
  image_eta_seconds: Generated<number | null>;
  batch_id: string | null;
  created_by_id: number | null;
  organization_id: number;
  preset_id: string | null;
}

export interface ProcessingProcessingpresetTable {
  id: string;
  name: string;
  is_system: number;
  category: string;
  platform: string;
  target_width: number | null;
  target_height: number | null;
  output_format: string;
  quality: number;
  resize_mode: string;
  resampling: string;
  crop_mode: string;
  crop_aspect_ratio: string;
  auto_orient: number;
  rotation_fixed: string;
  rotation_angle: number | null;
  rotation_expand: number;
  rotation_fill_color: string;
  flip_horizontal: number;
  flip_vertical: number;
  deskew: number;
  brightness: number | null;
  contrast_adjust: number | null;
  exposure_ev: number | null;
  gamma: number | null;
  shadows: number | null;
  highlights: number | null;
  auto_levels: number;
  auto_contrast: number;
  auto_white_balance: number;
  histogram_equalization: number;
  tone_curve_preset: string;
  saturation_adjust: number | null;
  vibrance: number | null;
  color_temperature: number | null;
  tint_adjust: number | null;
  color_profile: string;
  sharpen_amount: number | null;
  sharpen_radius: number | null;
  sharpen_threshold: number | null;
  clarity: number | null;
  denoise_method: string;
  denoise_strength: number | null;
  dehaze: number;
  dehaze_strength: number | null;
  lens_ca_removal: number;
  lens_ca_strength: number | null;
  lens_vignette_correction: number;
  lens_vignette_strength: number | null;
  lens_distortion_correction: number;
  lens_distortion_k1: number | null;
  lens_distortion_k2: number | null;
  purple_fringe_removal: number;
  purple_fringe_strength: number | null;
  despeckle: number;
  despeckle_strength: number | null;
  dust_scratch_removal: number;
  dust_scratch_radius: number | null;
  dust_scratch_threshold: number | null;
  moire_removal: number;
  moire_strength: number | null;
  descreen: number;
  descreen_strength: number | null;
  auto_trim: number;
  auto_trim_fuzz: number | null;
  remove_color_cast: number;
  color_cast_target: string;
  restore_faded: number;
  restore_faded_strength: number | null;
  binarize: number;
  binarize_method: string;
  binarize_block_size: number | null;
  invert_negative: number;
  watermark_text: string;
  watermark_position: string;
  watermark_opacity: number | null;
  watermark_color: string;
  border_width: number | null;
  border_color: string;
  aspect_ratio_pad: string;
  aspect_ratio_pad_color: string;
  circle_crop: number;
  circle_crop_background: string;
  dpi: number | null;
  background_removal: number;
  background_replacement: number;
  background_color: string;
  background_blur_radius: number | null;
  film_grain: number;
  film_grain_intensity: number | null;
  film_grain_size: number | null;
  film_grain_color: number;
  red_eye_removal: number;
  deconvolution_sharpen: number;
  deconvolution_sigma: number | null;
  deconvolution_method: string;
  content_dewarp: number;
  content_dewarp_strength: number | null;
  optimize_file_size: number;
  optimize_target_bytes: number | null;
  upscale_scale: number | null;
  quality_validation: number;
  quality_min_ssim: number | null;
  quality_min_psnr: number | null;
  created_at: string;
  updated_at: string;
  organization_id: number | null;
}

export interface TaskqueueQueuedtaskTable {
  id: string;
  name: string;
  queue: string;
  args: string;
  kwargs: string;
  status: string;
  run_at: string;
  soft_time_limit: number;
  time_limit: number;
  retries: number;
  crashes: number;
  kill_reason: string;
  group: string | null;
  callback: string | null;
  result: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  cancel_requested_at: string | null;
}

export interface Database {
  accounts_localaccount: AccountsLocalaccountTable;
  accounts_localsession: AccountsLocalsessionTable;
  accounts_organization: AccountsOrganizationTable;
  accounts_organizationmembership: AccountsOrganizationmembershipTable;
  auth_user: AuthUserTable;
  batches_batch: BatchesBatchTable;
  batches_batchimage: BatchesBatchimageTable;
  images_folder: ImagesFolderTable;
  images_image: ImagesImageTable;
  images_image_tags: ImagesImageTagsTable;
  images_outputimage: ImagesOutputimageTable;
  images_tag: ImagesTagTable;
  processing_processinghistory: ProcessingProcessinghistoryTable;
  processing_processingjob: ProcessingProcessingjobTable;
  processing_processingpreset: ProcessingProcessingpresetTable;
  taskqueue_queuedtask: TaskqueueQueuedtaskTable;
}

export const TABLE_NAMES = [
  'accounts_localaccount',
  'accounts_localsession',
  'accounts_organization',
  'accounts_organizationmembership',
  'auth_user',
  'batches_batch',
  'batches_batchimage',
  'images_folder',
  'images_image',
  'images_image_tags',
  'images_outputimage',
  'images_tag',
  'processing_processinghistory',
  'processing_processingjob',
  'processing_processingpreset',
  'taskqueue_queuedtask',
] as const;
