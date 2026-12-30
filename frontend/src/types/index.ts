// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

export interface Organization {
  id: string;
  name: string;
  slug: string;
  is_active: boolean;
  created_at: string;
}

export interface OrgMembership {
  id: string;
  organization: Organization;
  role: 'owner' | 'admin' | 'member';
  joined_at: string;
}

export interface User {
  id: string;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  memberships: OrgMembership[];
}

export interface Tag {
  id: number;
  name: string;
  color: string;
}

export interface Folder {
  id: string;
  name: string;
  parent: string | null;
  image_count: number;
  subfolder_count: number;
  created_at: string;
  updated_at: string;
}

/** The widths, in px, of the WebP thumbnails an import makes (`generate_thumbnails`). */
export type ThumbnailSize = '96' | '200' | '400';

export interface Image {
  id: string;
  organization: number;
  uploaded_by: number | null;
  uploaded_by_username: string | null;
  folder: string | null;
  filename: string;
  content_type: string;
  file_url: string | null;
  /**
   * What a grid or list shows: the largest thumbnail made so far; before any, the original, or
   * null for an image no browser draws, such as a TIFF.
   */
  thumbnail_url: string | null;
  /** One link per thumbnail width, null until that size is made; no fallback (for `srcset`). */
  thumbnails: Record<ThumbnailSize, string | null>;
  file_size: number;
  // null for such an image until its thumbnails exist (then the upright full-size dimensions)
  width: number | null;
  height: number | null;
  ai_detection_score: number | null;
  ai_detection_engine: string | null;
  ai_score_updated_at: string | null;
  ai_score_details: AiTestResult[] | null;
  tags: Tag[];
  exif_data: Record<string, unknown> | null;
  notes: string;
  is_deleted: boolean;
  /** Only on a deleted one: when the purge may erase it. */
  purge_at?: string;
  outputs_count: number;
  folder_name?: string | null;
  created_at: string;
}

export interface OutputImage {
  id: string;
  source: string;
  job: string;
  file_url: string | null;
  preset_label: string;
  format: string;
  width: number;
  height: number;
  file_size: number;
  quality: number;
  ai_detection_score: number | null;
  ai_detection_engine: string | null;
  ai_score_details: AiTestResult[] | null;
  exif_data: Record<string, unknown> | null;
  created_at: string;
}

export interface Batch {
  id: string;
  organization: number;
  created_by: number | null;
  created_by_username: string | null;
  name: string;
  description: string;
  image_count: number;
  last_run_at?: string | null;
  total_processed?: number;
  created_at: string;
  updated_at: string;
}

export interface BatchImage {
  id: string;
  image: Image;
  order: number;
  added_at: string;
}

// fit_down: fit, never enlarge (a source already within the size keeps its own; the responsive
// breakpoints use it)
export type ResizeMode = 'fit' | 'fit_down' | 'fill' | 'exact' | 'percent';
// The form keeps "no crop" as null; the API stores and takes 'none' (a saved preset, a job's payload),
// and otherwise only 'aspect_ratio' (with crop_aspect_ratio).
export type CropMode = 'aspect_ratio';
export type ApiCropMode = CropMode | 'none';
export type OutputFormat = 'jpeg' | 'png' | 'webp' | 'avif';

export interface ProcessingPreset {
  id: string;
  organization: number | null;
  name: string;
  is_system: boolean;
  target_width: number | null;
  target_height: number | null;
  output_format: OutputFormat;
  quality: number;
  resize_mode: ResizeMode;
  resampling: string;
  crop_mode: ApiCropMode | null;
  crop_aspect_ratio?: string;
  upscale_scale?: number | null;
  // Orientation & geometry
  auto_orient: boolean;
  rotation_fixed: string;
  rotation_angle: number | null;
  rotation_expand: boolean;
  rotation_fill_color: number[] | null;
  flip_horizontal: boolean;
  flip_vertical: boolean;
  deskew: boolean;
  // Exposure & tone
  brightness: number | null;
  contrast_adjust: number | null;
  exposure_ev: number | null;
  gamma: number | null;
  shadows: number | null;
  highlights: number | null;
  auto_levels: boolean;
  auto_contrast: boolean;
  auto_white_balance: boolean;
  histogram_equalization: boolean;
  tone_curve_preset: string;
  // Color
  saturation_adjust: number | null;
  vibrance: number | null;
  color_temperature: number | null;
  tint_adjust: number | null;
  color_profile: string;
  // Sharpening
  sharpen_amount: number | null;
  sharpen_radius: number | null;
  sharpen_threshold: number | null;
  clarity: number | null;
  // Noise reduction
  denoise_method: string;
  denoise_strength: number | null;
  // Lens corrections
  dehaze: boolean;
  dehaze_strength: number | null;
  lens_ca_removal: boolean;
  lens_ca_strength: number | null;
  lens_vignette_correction: boolean;
  lens_vignette_strength: number | null;
  lens_distortion_correction: boolean;
  lens_distortion_k1: number | null;
  lens_distortion_k2: number | null;
  purple_fringe_removal: boolean;
  purple_fringe_strength: number | null;
  // Scan fixes
  despeckle: boolean;
  despeckle_strength: number | null;
  dust_scratch_removal: boolean;
  dust_scratch_radius: number | null;
  dust_scratch_threshold: number | null;
  moire_removal: boolean;
  moire_strength: number | null;
  descreen: boolean;
  descreen_strength: number | null;
  auto_trim: boolean;
  auto_trim_fuzz: number | null;
  remove_color_cast: boolean;
  color_cast_target: string;
  restore_faded: boolean;
  restore_faded_strength: number | null;
  binarize: boolean;
  binarize_method: string;
  binarize_block_size: number | null;
  invert_negative: boolean;
  // Watermark
  watermark_text: string;
  watermark_position: string;
  watermark_opacity: number | null;
  watermark_color: string;
  // Canvas / border
  border_width: number | null;
  border_color: string;
  aspect_ratio_pad: string;
  aspect_ratio_pad_color: string;
  // The centered circle, transparent outside (JPEG: filled with circle_crop_background, blank is white)
  circle_crop?: boolean;
  circle_crop_background?: string;
  dpi: number | null;
  // Advanced operations
  film_grain: boolean;
  film_grain_intensity: number | null;
  film_grain_size: number | null;
  film_grain_color: boolean;
  red_eye_removal: boolean;
  deconvolution_sharpen: boolean;
  deconvolution_sigma: number | null;
  deconvolution_method: string;
  content_dewarp: boolean;
  content_dewarp_strength: number | null;
  optimize_file_size: boolean;
  optimize_target_bytes: number | null;
  created_at: string;
  updated_at: string;
}

/**
 * An entry of `GET /presets/`: a summary (the identity, the size and format). Everything else comes
 * from `GET /presets/{id}/`, so a preset loads whole.
 */
export type ProcessingPresetSummary = Pick<
  ProcessingPreset,
  | 'id'
  | 'name'
  | 'is_system'
  | 'created_at'
  | 'target_width'
  | 'target_height'
  | 'output_format'
  | 'quality'
  | 'resize_mode'
  | 'circle_crop'
>;

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'partial';

export interface JobError {
  image_id?: string;
  error: string;
}

export interface ProcessingJob {
  id: string;
  name: string;
  organization: number;
  created_by: number | null;
  created_by_username: string | null;
  batch: string | null;
  preset: string | null;
  preset_name: string | null;
  options_snapshot: Record<string, unknown>;
  status: JobStatus;
  total_images: number;
  completed_images: number;
  failed_images: number;
  progress_percent: number;
  /** What the running image is doing now (`resize`, `upscale`...); empty before it starts. */
  stage: string;
  /** The running image's share, 0 to 1 (the upscale weighs 90%). */
  image_progress: number;
  image_eta_seconds: number | null;
  /** One entry per failed picture; a failure of the job itself has no `image_id`. */
  error_summary: JobError[] | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

/**
 * An entry of `GET /platform-presets/` (`engine/packages/jobs-api/src/platform-presets.ts`). The responsive
 * breakpoints are widths only: `height` and `aspect_ratio` null, `resize_mode` "fit_down".
 */
export interface PlatformPreset {
  name: string;
  category: string;
  platform: string;
  width: number;
  height: number | null;
  aspect_ratio: string | null;
  resize_mode: ResizeMode;
  output_format: OutputFormat;
  quality: number;
  circle_crop: boolean;
  max_file_bytes: number | null;
  notes: string;
  source: string;
  /** The system preset seeded from this entry, which a job takes as `preset_id`; null until seeded. */
  preset_id: string | null;
}

export type UpscaleScale = 2 | 3 | 4;

export type ResamplingMethod = 'lanczos' | 'bicubic' | 'bilinear' | 'nearest';

export interface ProcessingOptions {
  resize_mode: ResizeMode;
  target_width: number | null;
  target_height: number | null;
  output_format: OutputFormat;
  quality: number;
  crop_mode: CropMode | null;
  crop_aspect_ratio: string;
  resampling: ResamplingMethod;
  /** Real-ESRGAN upscale after the resize (the API takes 2, 3 or 4); null is off. */
  upscale_scale: UpscaleScale | null;
  // Orientation & geometry
  auto_orient: boolean;
  rotation_fixed: string;
  rotation_angle: number | null;
  rotation_expand: boolean;
  flip_horizontal: boolean;
  flip_vertical: boolean;
  deskew: boolean;
  // Exposure & tone
  brightness: number | null;
  contrast_adjust: number | null;
  exposure_ev: number | null;
  gamma: number | null;
  shadows: number | null;
  highlights: number | null;
  auto_levels: boolean;
  auto_contrast: boolean;
  auto_white_balance: boolean;
  histogram_equalization: boolean;
  tone_curve_preset: string;
  // Color
  saturation_adjust: number | null;
  vibrance: number | null;
  color_temperature: number | null;
  tint_adjust: number | null;
  color_profile: string;
  // Sharpening
  sharpen_amount: number | null;
  sharpen_radius: number | null;
  sharpen_threshold: number | null;
  clarity: number | null;
  // Noise reduction
  denoise_method: string;
  denoise_strength: number | null;
  // Lens corrections
  dehaze: boolean;
  dehaze_strength: number | null;
  lens_ca_removal: boolean;
  lens_vignette_correction: boolean;
  lens_distortion_correction: boolean;
  purple_fringe_removal: boolean;
  // Scan fixes
  despeckle: boolean;
  dust_scratch_removal: boolean;
  moire_removal: boolean;
  descreen: boolean;
  auto_trim: boolean;
  remove_color_cast: boolean;
  restore_faded: boolean;
  binarize: boolean;
  invert_negative: boolean;
  // Watermark
  watermark_text: string;
  watermark_position: string;
  watermark_opacity: number | null;
  watermark_color: string;
  // Canvas / border
  border_width: number | null;
  border_color: string;
  aspect_ratio_pad: string;
  // No control shows these: they come from a preset (a platform preset's circle crop) and go out with
  // it, inline jobs and saved presets included; Reset or another preset sets them back
  circle_crop: boolean;
  circle_crop_background: string;
  dpi: number | null;
  // Advanced operations
  film_grain: boolean;
  film_grain_intensity: number | null;
  film_grain_size: number | null;
  film_grain_color: boolean;
  red_eye_removal: boolean;
  deconvolution_sharpen: boolean;
  deconvolution_sigma: number | null;
  deconvolution_method: string;
  content_dewarp: boolean;
  content_dewarp_strength: number | null;
  optimize_file_size: boolean;
  optimize_target_bytes: number | null;
}

export interface BatchRun {
  id: string;
  name: string;
  created_by_username: string | null;
  preset_name: string | null;
  options_snapshot: Record<string, unknown>;
  status: JobStatus;
  total_images: number;
  completed_images: number;
  failed_images: number;
  progress_percent: number;
  output_count: number;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface ProcessingHistoryEntry {
  id: string;
  image: string;
  job: string;
  output: string | null;
  operation: string;
  parameters: Record<string, unknown>;
  status: 'success' | 'failed';
  error_message: string | null;
  duration_ms: number;
  created_at: string;
}

export interface PaginatedResponse<T> {
  /** The whole list's length; only the image and batch lists send it (`include_count`). */
  count?: number;
  results: T[];
  next: string | null;
  previous: string | null;
}

export interface Toast {
  id: string;
  message: string;
  severity: 'success' | 'error' | 'warning' | 'info';
  duration?: number;
}

// ── AI Scoring ──────────────────────────────────────────────────────

export interface AiTestResult {
  key: string;
  label: string;
  score: number;
  weight: number;
}

export interface AiScoreResult {
  score: number;
  engine: string;
  updated_at: string;
  tests: AiTestResult[];
}

/** `GET /jobs/estimate/`: what an upscale of this input will use and take on this machine. */
export interface UpscaleEstimate {
  is_estimate: true;
  seconds: number;
  seconds_min: number;
  seconds_max: number;
  tiles: number;
  backend: 'realesrgan' | 'lanczos';
  reason_code: string | null;
  reason: string | null;
  output_width: number;
  output_height: number;
  max_input_pixels: number;
  /** False until this machine has been measured. */
  calibrated: boolean;
  /** A measurement is running: ask again. */
  calibrating: boolean;
}
