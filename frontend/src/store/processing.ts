// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import type {
  ProcessingOptions,
  ProcessingPreset,
  ProcessingPresetSummary,
  ProcessingJob,
  PlatformPreset,
} from '@/types';
import * as api from '@/api/endpoints';
import { pageModule } from '@/modules';

export const DEFAULT_OPTIONS: ProcessingOptions = {
  resize_mode: 'fit',
  target_width: null,
  target_height: null,
  output_format: 'png',
  quality: 90,
  crop_mode: null,
  crop_aspect_ratio: '',
  resampling: 'lanczos',
  upscale_scale: null,
  // Orientation & geometry
  auto_orient: false,
  rotation_fixed: '',
  rotation_angle: null,
  rotation_expand: true,
  flip_horizontal: false,
  flip_vertical: false,
  deskew: false,
  // Exposure & tone
  brightness: null,
  contrast_adjust: null,
  exposure_ev: null,
  gamma: null,
  shadows: null,
  highlights: null,
  auto_levels: false,
  auto_contrast: false,
  auto_white_balance: false,
  histogram_equalization: false,
  tone_curve_preset: '',
  // Color
  saturation_adjust: null,
  vibrance: null,
  color_temperature: null,
  tint_adjust: null,
  color_profile: '',
  // Sharpening
  sharpen_amount: null,
  sharpen_radius: null,
  sharpen_threshold: null,
  clarity: null,
  // Noise reduction
  denoise_method: '',
  denoise_strength: null,
  // Lens corrections
  dehaze: false,
  dehaze_strength: null,
  lens_ca_removal: false,
  lens_vignette_correction: false,
  lens_distortion_correction: false,
  purple_fringe_removal: false,
  // Scan fixes
  despeckle: false,
  dust_scratch_removal: false,
  moire_removal: false,
  descreen: false,
  auto_trim: false,
  remove_color_cast: false,
  restore_faded: false,
  binarize: false,
  invert_negative: false,
  // Watermark
  watermark_text: '',
  watermark_position: 'bottom_right',
  watermark_opacity: null,
  watermark_color: '#ffffff',
  // Canvas / border
  border_width: null,
  border_color: '#000000',
  aspect_ratio_pad: '',
  // No control: only a preset sets them (the X and Instagram profile photos)
  circle_crop: false,
  circle_crop_background: '',
  dpi: null,
  // Advanced operations
  film_grain: false,
  film_grain_intensity: null,
  film_grain_size: null,
  film_grain_color: true,
  red_eye_removal: false,
  deconvolution_sharpen: false,
  deconvolution_sigma: null,
  deconvolution_method: 'wiener',
  content_dewarp: false,
  content_dewarp_strength: null,
  optimize_file_size: false,
  optimize_target_bytes: null,
};

/** The options before anything is chosen: the app's, and a module's. */
export function defaultOptions(): ProcessingOptions {
  return { ...DEFAULT_OPTIONS, ...pageModule.options?.read({}) };
}

/**
 * The options as the API takes them, for a job or a preset. It wants "none" for no crop. A step that
 * is off sends no ratio or size, so a value the form no longer shows (a ratio typed before Crop Mode
 * went back to None, a size before Optimize File Size went off) can't get the request refused; the
 * pipeline reads neither while its step is off.
 */
function toApiOptions(opts: ProcessingOptions) {
  return {
    ...opts,
    crop_mode: opts.crop_mode ?? ('none' as const),
    crop_aspect_ratio: opts.crop_mode === 'aspect_ratio' ? opts.crop_aspect_ratio : '',
    optimize_target_bytes: opts.optimize_file_size ? opts.optimize_target_bytes : null,
    ...pageModule.options?.send?.(opts),
  };
}

/** Every option equal, a module's included, compared by value: the form writes back a copy. */
function sameOptions(a: ProcessingOptions, b: ProcessingOptions): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ProcessingOptions>;
  return [...keys].every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

/** A preset a job is sent by (`preset_id`), with the options it loaded into the form. */
interface JobPreset {
  id: string;
  options: ProcessingOptions;
}

interface ProcessingState {
  currentOptions: ProcessingOptions;
  /**
   * The platform preset last loaded, which a job is sent by while `currentOptions` are still the
   * ones it loaded: the API then freezes the preset's own values. Any edit sends the options inline
   * instead, its circle crop with them (`circle_crop` is an option no control shows); another
   * preset, Reset or a lock clears it.
   */
  jobPreset: JobPreset | null;
  presets: ProcessingPresetSummary[];
  platformPresets: PlatformPreset[];
  activeJobs: Map<string, ProcessingJob>;

  // Option actions
  setOptions: (options: Partial<ProcessingOptions>) => void;
  resetOptions: () => void;
  /** Drop the jobs, presets and options (the lock screen). */
  reset: () => void;

  // Preset actions
  /**
   * Load a preset's values into the options. With `sendById` (a platform preset, fetched by its
   * `preset_id`), a job is sent by that id while the options stay as loaded (`jobPreset`).
   */
  loadPreset: (preset: Partial<ProcessingPreset>, options?: { sendById?: boolean }) => void;
  fetchPresets: () => Promise<void>;
  fetchPlatformPresets: () => Promise<void>;
  savePreset: (name: string) => Promise<ProcessingPreset>;
  deletePreset: (id: string) => Promise<void>;

  // Job actions
  /**
   * Send a job: by `preset_id` when given; else inline `options` when given; else the current
   * options, by the loaded platform preset's id while they are unchanged (`jobPreset`), else inline.
   */
  submitJob: (params: {
    preset_id?: string;
    image_ids?: string[];
    batch_id?: string;
    options?: ProcessingOptions;
  }) => Promise<ProcessingJob>;
  fetchJobs: (batchId?: string) => Promise<void>;
  cancelJob: (id: string) => Promise<void>;
  deleteJob: (id: string) => Promise<void>;
  pollJobStatus: (id: string) => Promise<ProcessingJob>;
  removeJob: (id: string) => void;
  renameJob: (id: string, name: string) => Promise<void>;
}

export const useProcessingStore = create<ProcessingState>((set, get) => ({
  currentOptions: defaultOptions(),
  jobPreset: null,
  presets: [],
  platformPresets: [],
  activeJobs: new Map(),

  // ── Option actions ───────────────────────────────────────────────

  setOptions: (options) =>
    set((state) => ({
      currentOptions: { ...state.currentOptions, ...options },
    })),

  resetOptions: () => set({ currentOptions: defaultOptions(), jobPreset: null }),

  // Platform presets stay: they hold no library data.
  reset: () =>
    set({
      currentOptions: defaultOptions(),
      jobPreset: null,
      presets: [],
      activeJobs: new Map(),
    }),

  // ── Preset actions ───────────────────────────────────────────────

  loadPreset: (preset, { sendById = false } = {}) => {
    const options: ProcessingOptions = {
      resize_mode: preset.resize_mode ?? 'fit',
      target_width: preset.target_width ?? null,
      target_height: preset.target_height ?? null,
      output_format: preset.output_format ?? 'png',
      quality: preset.quality ?? 90,
      // A saved preset says "none"; the form (and its schema) knows only Aspect Ratio or nothing
      crop_mode: preset.crop_mode === 'aspect_ratio' ? 'aspect_ratio' : null,
      crop_aspect_ratio: preset.crop_aspect_ratio ?? '',
      resampling: (preset.resampling as ProcessingOptions['resampling']) || 'lanczos',
      upscale_scale:
        preset.upscale_scale === 2 || preset.upscale_scale === 3 || preset.upscale_scale === 4
          ? preset.upscale_scale
          : null,
      // Orientation & geometry
      auto_orient: preset.auto_orient ?? false,
      rotation_fixed: preset.rotation_fixed ?? '',
      rotation_angle: preset.rotation_angle ?? null,
      rotation_expand: preset.rotation_expand ?? true,
      flip_horizontal: preset.flip_horizontal ?? false,
      flip_vertical: preset.flip_vertical ?? false,
      deskew: preset.deskew ?? false,
      // Exposure & tone
      brightness: preset.brightness ?? null,
      contrast_adjust: preset.contrast_adjust ?? null,
      exposure_ev: preset.exposure_ev ?? null,
      gamma: preset.gamma ?? null,
      shadows: preset.shadows ?? null,
      highlights: preset.highlights ?? null,
      auto_levels: preset.auto_levels ?? false,
      auto_contrast: preset.auto_contrast ?? false,
      auto_white_balance: preset.auto_white_balance ?? false,
      histogram_equalization: preset.histogram_equalization ?? false,
      tone_curve_preset: preset.tone_curve_preset ?? '',
      // Color
      saturation_adjust: preset.saturation_adjust ?? null,
      vibrance: preset.vibrance ?? null,
      color_temperature: preset.color_temperature ?? null,
      tint_adjust: preset.tint_adjust ?? null,
      color_profile: preset.color_profile ?? '',
      // Sharpening
      sharpen_amount: preset.sharpen_amount ?? null,
      sharpen_radius: preset.sharpen_radius ?? null,
      sharpen_threshold: preset.sharpen_threshold ?? null,
      clarity: preset.clarity ?? null,
      // Noise reduction
      denoise_method: preset.denoise_method ?? '',
      denoise_strength: preset.denoise_strength ?? null,
      // Lens corrections
      dehaze: preset.dehaze ?? false,
      dehaze_strength: preset.dehaze_strength ?? null,
      lens_ca_removal: preset.lens_ca_removal ?? false,
      lens_vignette_correction: preset.lens_vignette_correction ?? false,
      lens_distortion_correction: preset.lens_distortion_correction ?? false,
      purple_fringe_removal: preset.purple_fringe_removal ?? false,
      // Scan fixes
      despeckle: preset.despeckle ?? false,
      dust_scratch_removal: preset.dust_scratch_removal ?? false,
      moire_removal: preset.moire_removal ?? false,
      descreen: preset.descreen ?? false,
      auto_trim: preset.auto_trim ?? false,
      remove_color_cast: preset.remove_color_cast ?? false,
      restore_faded: preset.restore_faded ?? false,
      binarize: preset.binarize ?? false,
      invert_negative: preset.invert_negative ?? false,
      // Watermark
      watermark_text: preset.watermark_text ?? '',
      watermark_position: preset.watermark_position ?? 'bottom_right',
      watermark_opacity: preset.watermark_opacity ?? null,
      watermark_color: preset.watermark_color ?? '#ffffff',
      // Canvas / border
      border_width: preset.border_width ?? null,
      border_color: preset.border_color ?? '#000000',
      aspect_ratio_pad: preset.aspect_ratio_pad ?? '',
      circle_crop: preset.circle_crop ?? false,
      circle_crop_background: preset.circle_crop_background ?? '',
      dpi: preset.dpi ?? null,
      // Advanced operations
      film_grain: preset.film_grain ?? false,
      film_grain_intensity: preset.film_grain_intensity ?? null,
      film_grain_size: preset.film_grain_size ?? null,
      film_grain_color: preset.film_grain_color ?? true,
      red_eye_removal: preset.red_eye_removal ?? false,
      deconvolution_sharpen: preset.deconvolution_sharpen ?? false,
      deconvolution_sigma: preset.deconvolution_sigma ?? null,
      deconvolution_method: preset.deconvolution_method ?? 'wiener',
      content_dewarp: preset.content_dewarp ?? false,
      content_dewarp_strength: preset.content_dewarp_strength ?? null,
      optimize_file_size: preset.optimize_file_size ?? false,
      optimize_target_bytes: preset.optimize_target_bytes ?? null,
      ...pageModule.options?.read(preset),
    };
    set({
      currentOptions: options,
      jobPreset: sendById && preset.id ? { id: preset.id, options } : null,
    });
  },

  fetchPresets: async () => {
    try {
      const { data } = await api.listPresets();
      set({ presets: data });
    } catch {
      // What was listed stays; the next open asks again.
    }
  },

  fetchPlatformPresets: async () => {
    try {
      const { data } = await api.listPlatformPresets();
      set({ platformPresets: data });
    } catch {
      // Silently fail -- platform presets are non-critical
    }
  },

  savePreset: async (name) => {
    const { data } = await api.createPreset({ name, ...toApiOptions(get().currentOptions) });
    set((state) => ({ presets: [...state.presets, data] }));
    return data;
  },

  deletePreset: async (id) => {
    await api.deletePreset(id);
    set((state) => ({
      presets: state.presets.filter((p) => p.id !== id),
    }));
  },

  // ── Job actions ──────────────────────────────────────────────────

  submitJob: async (params) => {
    const { currentOptions, jobPreset } = get();
    const presetId =
      params.preset_id ??
      (!params.options && jobPreset && sameOptions(currentOptions, jobPreset.options)
        ? jobPreset.id
        : undefined);

    // Build job payload: use preset_id if available, otherwise send
    // current options inline so no throwaway preset is created.
    let jobPayload: Parameters<typeof api.createJob>[0];
    if (presetId) {
      jobPayload = {
        preset_id: presetId,
        image_ids: params.image_ids,
        batch_id: params.batch_id,
      };
    } else {
      jobPayload = {
        image_ids: params.image_ids,
        batch_id: params.batch_id,
        ...toApiOptions(params.options ?? currentOptions),
      };
    }

    const { data } = await api.createJob(jobPayload);
    set((state) => {
      const next = new Map(state.activeJobs);
      next.set(data.id, data);
      return { activeJobs: next };
    });
    return data;
  },

  fetchJobs: async (batchId) => {
    try {
      const params = batchId ? { batch_id: batchId } : undefined;
      const { data } = await api.listJobs(params);
      const jobMap = new Map<string, ProcessingJob>();
      for (const job of data.results) {
        jobMap.set(job.id, job);
      }
      set({ activeJobs: jobMap });
    } catch {
      // The jobs already held stay; polling asks about them again.
    }
  },

  cancelJob: async (id) => {
    await api.cancelJob(id);
    set((state) => {
      const next = new Map(state.activeJobs);
      const job = next.get(id);
      if (job) {
        next.set(id, { ...job, status: 'cancelled' });
      }
      return { activeJobs: next };
    });
  },

  pollJobStatus: async (id) => {
    const { data } = await api.getJob(id);
    set((state) => {
      const next = new Map(state.activeJobs);
      next.set(id, data);
      return { activeJobs: next };
    });
    return data;
  },

  removeJob: (id) =>
    set((state) => {
      const next = new Map(state.activeJobs);
      next.delete(id);
      return { activeJobs: next };
    }),

  deleteJob: async (id) => {
    await api.deleteJob(id);
    set((state) => {
      const next = new Map(state.activeJobs);
      next.delete(id);
      return { activeJobs: next };
    });
  },

  renameJob: async (id, name) => {
    const { data } = await api.renameJob(id, name);
    set((state) => {
      const next = new Map(state.activeJobs);
      if (next.has(id)) {
        next.set(id, data);
      }
      return { activeJobs: next };
    });
  },
}));
