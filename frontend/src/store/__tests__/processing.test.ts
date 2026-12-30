// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useProcessingStore, DEFAULT_OPTIONS, defaultOptions } from '../processing';
import * as api from '@/api/endpoints';
import { setPageModule } from '@/modules';
import type { ProcessingPreset, ProcessingJob, PlatformPreset } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listPresets: vi.fn(),
  listPlatformPresets: vi.fn(),
  createPreset: vi.fn(),
  deletePreset: vi.fn(),
  createJob: vi.fn(),
  listJobs: vi.fn(),
  cancelJob: vi.fn(),
  deleteJob: vi.fn(),
  getJob: vi.fn(),
  renameJob: vi.fn(),
}));

const mockPreset: ProcessingPreset = {
  id: 'preset-1',
  organization: null,
  name: 'Instagram Post',
  is_system: false,
  target_width: 1080,
  target_height: 1080,
  output_format: 'jpeg',
  quality: 85,
  resize_mode: 'fill',
  resampling: 'bicubic',
  crop_mode: 'aspect_ratio',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as ProcessingPreset;

function makeJob(id: string, status: ProcessingJob['status'] = 'pending'): ProcessingJob {
  return {
    id,
    name: `Job ${id}`,
    organization: 1,
    created_by: 1,
    created_by_username: 'tester',
    batch: null,
    preset: null,
    preset_name: null,
    options_snapshot: {},
    status,
    total_images: 5,
    completed_images: 0,
    failed_images: 0,
    progress_percent: 0,
    stage: '',
    image_progress: 0,
    image_eta_seconds: null,
    error_summary: null,
    started_at: null,
    completed_at: null,
    created_at: '2026-01-01T00:00:00Z',
  };
}

/** A module's options, made up: a switch, a name and a set of settings, read from a preset and sent with the rest. */
interface Sketch {
  hatching: boolean;
  pencil: string | null;
  strokes: { width?: number };
}
const SKETCH = {
  options: {
    read: (preset: Partial<ProcessingPreset>): Sketch => {
      const { hatching = false, pencil = null, strokes = {} } = preset as Partial<Sketch>;
      return { hatching, pencil, strokes };
    },
    send: (options: object) => ({ pencil: (options as Sketch).pencil ?? '' }),
  },
};

describe('a module’s options', () => {
  const store = () => useProcessingStore.getState();
  beforeEach(() => {
    vi.mocked(api.createJob).mockResolvedValue({ data: makeJob('job-s') } as never);
    vi.mocked(api.createPreset).mockResolvedValue({ data: mockPreset } as never);
    setPageModule(SKETCH);
    store().resetOptions();
  });
  afterEach(() => {
    setPageModule({});
    store().resetOptions();
  });

  it('start with its own values, and go back to them on Reset and behind the lock', () => {
    const start = { ...DEFAULT_OPTIONS, hatching: false, pencil: null, strokes: {} };
    expect(defaultOptions()).toEqual(start);
    for (const back of [store().resetOptions, store().reset]) {
      store().setOptions({ hatching: true } as object);
      back();
      expect(store().currentOptions).toEqual(start);
    }
  });

  it('come with a preset, and leave with the next', () => {
    store().loadPreset({ hatching: true, strokes: { width: 2 } } as Partial<ProcessingPreset>);
    expect(store().currentOptions).toMatchObject({ hatching: true, strokes: { width: 2 } });
    store().loadPreset({});
    expect(store().currentOptions).toMatchObject({ hatching: false, strokes: {} });
  });

  it('are sent as they are or as the module words them, with a job and a preset', async () => {
    store().setOptions({ hatching: true, strokes: { width: 2 } } as object);
    const sent = { hatching: true, strokes: { width: 2 }, pencil: '' };
    await store().submitJob({ image_ids: ['img-1'] });
    expect(api.createJob).toHaveBeenCalledWith(expect.objectContaining(sent));
    await store().savePreset('Sketch');
    expect(api.createPreset).toHaveBeenCalledWith(expect.objectContaining(sent));
  });

  it('count when a loaded preset is compared: by value, so a copy is the same', async () => {
    store().loadPreset({ id: 'p', strokes: { width: 2 } } as Partial<ProcessingPreset>, {
      sendById: true,
    });
    store().setOptions({ strokes: { width: 2 } } as object);
    await store().submitJob({ batch_id: 'b' });
    expect(api.createJob).toHaveBeenLastCalledWith({
      preset_id: 'p',
      batch_id: 'b',
      image_ids: undefined,
    });
    store().setOptions({ strokes: { width: 3 } } as object);
    await store().submitJob({ batch_id: 'b' });
    expect(api.createJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ strokes: { width: 3 } }),
    );
  });
});

describe('useProcessingStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useProcessingStore.setState({
      currentOptions: { ...DEFAULT_OPTIONS },
      jobPreset: null,
      presets: [],
      platformPresets: [],
      activeJobs: new Map(),
    });
  });

  describe('DEFAULT_OPTIONS', () => {
    it('is a plain conversion', () => {
      expect(DEFAULT_OPTIONS.resize_mode).toBe('fit');
      expect(DEFAULT_OPTIONS.output_format).toBe('png');
      expect(DEFAULT_OPTIONS.quality).toBe(90);
      expect(DEFAULT_OPTIONS.resampling).toBe('lanczos');
      expect(DEFAULT_OPTIONS.target_width).toBeNull();
      expect(DEFAULT_OPTIONS.target_height).toBeNull();
      expect(DEFAULT_OPTIONS.crop_mode).toBeNull();
    });
  });

  describe('setOptions', () => {
    it('does not affect options it does not name', () => {
      useProcessingStore.getState().setOptions({ quality: 75 });
      expect(useProcessingStore.getState().currentOptions.quality).toBe(75);
      expect(useProcessingStore.getState().currentOptions.resize_mode).toBe('fit');
    });

    it('updates multiple options at once', () => {
      useProcessingStore.getState().setOptions({
        quality: 50,
        output_format: 'webp',
        resize_mode: 'exact',
      });
      const opts = useProcessingStore.getState().currentOptions;
      expect(opts.quality).toBe(50);
      expect(opts.output_format).toBe('webp');
      expect(opts.resize_mode).toBe('exact');
    });
  });

  describe('resetOptions', () => {
    it('restores all options to defaults', () => {
      useProcessingStore.getState().setOptions({
        quality: 10,
        deskew: true,
        resize_mode: 'exact',
      });
      useProcessingStore.getState().resetOptions();
      expect(useProcessingStore.getState().currentOptions).toEqual(DEFAULT_OPTIONS);
    });
  });

  describe('loadPreset upscale', () => {
    it('takes 2, 3 and 4 from a preset and reads anything else as off', () => {
      const load = (upscale_scale: unknown) => {
        useProcessingStore
          .getState()
          .loadPreset({ ...mockPreset, upscale_scale } as Partial<ProcessingPreset>);
        return useProcessingStore.getState().currentOptions.upscale_scale;
      };
      expect(load(3)).toBe(3);
      expect(load(5)).toBeNull();
      expect(load(null)).toBeNull();
      expect(load(undefined)).toBeNull();
    });
  });

  describe('loadPreset', () => {
    it('applies preset values to currentOptions', () => {
      useProcessingStore.getState().loadPreset(mockPreset);
      const opts = useProcessingStore.getState().currentOptions;
      expect(opts.target_width).toBe(1080);
      expect(opts.target_height).toBe(1080);
      expect(opts.output_format).toBe('jpeg');
      expect(opts.quality).toBe(85);
      expect(opts.resize_mode).toBe('fill');
      expect(opts.resampling).toBe('bicubic');
      expect(opts.crop_mode).toBe('aspect_ratio');
    });

    it('starts from the defaults: a preset without an option has it off', () => {
      useProcessingStore.getState().setOptions({ deskew: true, clarity: 20 });
      useProcessingStore.getState().loadPreset(mockPreset);
      expect(useProcessingStore.getState().currentOptions).toMatchObject({
        deskew: false,
        clarity: null,
      });
    });

    it('defaults resampling to lanczos when preset has empty resampling', () => {
      const presetNoResampling = { ...mockPreset, resampling: '' };
      useProcessingStore.getState().loadPreset(presetNoResampling);
      expect(useProcessingStore.getState().currentOptions.resampling).toBe('lanczos');
    });

    it('reads a saved preset’s crop_mode "none" as no crop, which the form’s schema accepts', () => {
      useProcessingStore.getState().loadPreset({ ...mockPreset, crop_mode: 'none' });
      expect(useProcessingStore.getState().currentOptions.crop_mode).toBeNull();
    });
  });

  // ── Preset fetch/save/delete ─────────────────────────────────────

  describe('fetchPresets', () => {
    it('populates presets on success', async () => {
      const presets = [mockPreset, { ...mockPreset, id: 'preset-2' }];
      vi.mocked(api.listPresets).mockResolvedValueOnce({ data: presets } as never);
      await useProcessingStore.getState().fetchPresets();
      expect(useProcessingStore.getState().presets).toEqual(presets);
    });

    it('keeps the presets it holds on error', async () => {
      useProcessingStore.setState({ presets: [mockPreset] });
      vi.mocked(api.listPresets).mockRejectedValueOnce(new Error('boom'));
      await useProcessingStore.getState().fetchPresets();
      expect(useProcessingStore.getState().presets).toEqual([mockPreset]);
    });
  });

  describe('fetchPlatformPresets', () => {
    it('populates platformPresets on success', async () => {
      const platformPresets: PlatformPreset[] = [
        {
          name: 'Twitter/X Profile',
          category: 'profile',
          platform: 'twitter',
          width: 400,
          height: 400,
          aspect_ratio: '1:1',
          resize_mode: 'fill',
          output_format: 'png',
          quality: 90,
          circle_crop: true,
          max_file_bytes: 2 * 1024 * 1024,
          notes: '',
          source: '',
          preset_id: 'a3e5c7d9-1b2f-4a6c-8e0d-2f4b6d8a0c1e',
        },
        {
          name: 'Responsive 1280w',
          category: 'responsive',
          platform: 'web',
          width: 1280,
          height: null,
          aspect_ratio: null,
          resize_mode: 'fit_down',
          output_format: 'webp',
          quality: 85,
          circle_crop: false,
          max_file_bytes: null,
          notes: '',
          source: '',
          preset_id: null,
        },
      ];
      vi.mocked(api.listPlatformPresets).mockResolvedValueOnce({ data: platformPresets } as never);
      await useProcessingStore.getState().fetchPlatformPresets();
      expect(useProcessingStore.getState().platformPresets).toEqual(platformPresets);
    });

    it('silently swallows errors (non-critical)', async () => {
      vi.mocked(api.listPlatformPresets).mockRejectedValueOnce(new Error('platform fail'));
      await expect(useProcessingStore.getState().fetchPlatformPresets()).resolves.toBeUndefined();
      // platformPresets stays empty
      expect(useProcessingStore.getState().platformPresets).toEqual([]);
    });
  });

  describe('savePreset', () => {
    it('appends the new preset to the list', async () => {
      vi.mocked(api.createPreset).mockResolvedValueOnce({ data: mockPreset } as never);
      const created = await useProcessingStore.getState().savePreset('Instagram Post');
      expect(created).toBe(mockPreset);
      expect(useProcessingStore.getState().presets).toContain(mockPreset);
    });

    it('sends crop_mode "none" when crop_mode is null', async () => {
      vi.mocked(api.createPreset).mockResolvedValueOnce({ data: mockPreset } as never);
      await useProcessingStore.getState().savePreset('My Preset');
      const payload = vi.mocked(api.createPreset).mock.calls[0][0] as { crop_mode: string };
      expect(payload.crop_mode).toBe('none');
    });

    it('passes through crop_mode when set', async () => {
      useProcessingStore.getState().setOptions({ crop_mode: 'aspect_ratio' });
      vi.mocked(api.createPreset).mockResolvedValueOnce({ data: mockPreset } as never);
      await useProcessingStore.getState().savePreset('My Preset');
      const payload = vi.mocked(api.createPreset).mock.calls[0][0] as { crop_mode: string };
      expect(payload.crop_mode).toBe('aspect_ratio');
    });

    it('leaves out the ratio and the size of a step that is off', async () => {
      vi.mocked(api.createPreset).mockResolvedValueOnce({ data: mockPreset } as never);
      useProcessingStore.getState().setOptions({
        crop_mode: null,
        crop_aspect_ratio: '16x9',
        optimize_file_size: false,
        optimize_target_bytes: 512,
      });
      await useProcessingStore.getState().savePreset('Off');
      expect(api.createPreset).toHaveBeenCalledWith(
        expect.objectContaining({ crop_aspect_ratio: '', optimize_target_bytes: null }),
      );
    });
  });

  describe('deletePreset', () => {
    it('removes the preset from the list', async () => {
      const second = { ...mockPreset, id: 'preset-2' };
      useProcessingStore.setState({ presets: [mockPreset, second] });
      vi.mocked(api.deletePreset).mockResolvedValueOnce({ data: {} } as never);
      await useProcessingStore.getState().deletePreset('preset-1');
      expect(useProcessingStore.getState().presets).toEqual([second]);
    });

    it('is a no-op for an unknown id', async () => {
      useProcessingStore.setState({ presets: [mockPreset] });
      vi.mocked(api.deletePreset).mockResolvedValueOnce({ data: {} } as never);
      await useProcessingStore.getState().deletePreset('does-not-exist');
      expect(useProcessingStore.getState().presets).toEqual([mockPreset]);
    });
  });

  // ── Job actions ─────────────────────────────────────────────────

  describe('submitJob', () => {
    it('sends preset_id payload when preset_id is given', async () => {
      const job = makeJob('job-1');
      vi.mocked(api.createJob).mockResolvedValueOnce({ data: job } as never);
      const result = await useProcessingStore.getState().submitJob({
        preset_id: 'preset-1',
        image_ids: ['img-1'],
        batch_id: 'batch-1',
      });
      expect(result).toBe(job);
      const payload = vi.mocked(api.createJob).mock.calls[0][0];
      expect(payload).toEqual({
        preset_id: 'preset-1',
        image_ids: ['img-1'],
        batch_id: 'batch-1',
      });
    });

    it('inlines current options when no preset_id is given', async () => {
      const job = makeJob('job-2');
      vi.mocked(api.createJob).mockResolvedValueOnce({ data: job } as never);
      useProcessingStore.getState().setOptions({
        target_width: 800,
        target_height: 600,
        crop_mode: 'aspect_ratio',
      });
      await useProcessingStore.getState().submitJob({ image_ids: ['img-1'] });
      const payload = vi.mocked(api.createJob).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.target_width).toBe(800);
      expect(payload.target_height).toBe(600);
      expect(payload.crop_mode).toBe('aspect_ratio');
      expect(payload.image_ids).toEqual(['img-1']);
    });

    it('uses explicit options over store state when provided', async () => {
      const job = makeJob('job-3');
      vi.mocked(api.createJob).mockResolvedValueOnce({ data: job } as never);
      useProcessingStore.getState().setOptions({ quality: 50 });
      await useProcessingStore.getState().submitJob({
        image_ids: ['img-1'],
        options: { ...DEFAULT_OPTIONS, quality: 99 },
      });
      const payload = vi.mocked(api.createJob).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.quality).toBe(99);
    });

    it('coerces null crop_mode to "none" inline', async () => {
      const job = makeJob('job-4');
      vi.mocked(api.createJob).mockResolvedValueOnce({ data: job } as never);
      await useProcessingStore.getState().submitJob({ image_ids: ['img-1'] });
      const payload = vi.mocked(api.createJob).mock.calls[0][0] as Record<string, unknown>;
      expect(payload.crop_mode).toBe('none');
    });

    it('sends the ratio and the size only while their steps are on', async () => {
      vi.mocked(api.createJob)
        .mockResolvedValueOnce({ data: makeJob('job-on') } as never)
        .mockResolvedValueOnce({ data: makeJob('job-off') } as never);
      const options = {
        crop_aspect_ratio: '16:9',
        optimize_target_bytes: 200 * 1024,
      };
      useProcessingStore.getState().setOptions({
        ...options,
        crop_mode: 'aspect_ratio',
        optimize_file_size: true,
      });
      await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
      expect(api.createJob).toHaveBeenLastCalledWith(expect.objectContaining(options));

      useProcessingStore.getState().setOptions({ crop_mode: null, optimize_file_size: false });
      await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
      expect(api.createJob).toHaveBeenLastCalledWith(
        expect.objectContaining({
          crop_mode: 'none',
          crop_aspect_ratio: '',
          optimize_target_bytes: null,
        }),
      );
    });

    describe('after a platform preset was loaded to be sent by id', () => {
      // The system preset seeded from "Responsive 1280w", as GET /presets/{id}/ returns it
      const RESPONSIVE = {
        id: 'responsive-1280',
        name: 'Responsive 1280w',
        is_system: true,
        target_width: 1280,
        target_height: null,
        resize_mode: 'fit_down',
        output_format: 'webp',
        quality: 85,
      } as Partial<ProcessingPreset>;
      const lastPayload = () =>
        vi.mocked(api.createJob).mock.lastCall?.[0] as Record<string, unknown>;

      beforeEach(() => {
        vi.mocked(api.createJob).mockResolvedValue({ data: makeJob('job-p') } as never);
        useProcessingStore.getState().loadPreset(RESPONSIVE, { sendById: true });
      });

      it('loads its values into the options: a width alone, fit_down, WebP 85', () => {
        expect(useProcessingStore.getState().currentOptions).toMatchObject({
          target_width: 1280,
          target_height: null,
          resize_mode: 'fit_down',
          output_format: 'webp',
          quality: 85,
        });
      });

      it('sends the job by its preset_id while the options are as loaded', async () => {
        // What the editor's form writes back after loading: the same values, a new object
        const { currentOptions } = useProcessingStore.getState();
        useProcessingStore.getState().setOptions({ ...currentOptions });
        await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
        expect(lastPayload()).toEqual({
          preset_id: 'responsive-1280',
          image_ids: undefined,
          batch_id: 'batch-1',
        });
      });

      it('sends the options inline once one changed, and by id again once it is back', async () => {
        useProcessingStore.getState().setOptions({ target_width: 1000 });
        await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
        expect(lastPayload()).not.toHaveProperty('preset_id');
        expect(lastPayload()).toMatchObject({
          batch_id: 'batch-1',
          target_width: 1000,
          target_height: null,
          resize_mode: 'fit_down',
          output_format: 'webp',
          quality: 85,
        });

        useProcessingStore.getState().setOptions({ target_width: 1280 });
        await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
        expect(lastPayload()).toHaveProperty('preset_id', 'responsive-1280');
      });

      it('sends explicit options inline', async () => {
        await useProcessingStore.getState().submitJob({
          batch_id: 'batch-1',
          options: useProcessingStore.getState().currentOptions,
        });
        expect(lastPayload()).not.toHaveProperty('preset_id');
      });

      it.each([
        ['another preset', () => useProcessingStore.getState().loadPreset(mockPreset)],
        ['Reset', () => useProcessingStore.getState().resetOptions()],
        ['a lock', () => useProcessingStore.getState().reset()],
      ])('forgets the preset after %s', async (_what, forget) => {
        forget();
        expect(useProcessingStore.getState().jobPreset).toBeNull();
        await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
        expect(lastPayload()).not.toHaveProperty('preset_id');
      });
    });

    describe('a platform preset’s circle crop, which no control shows', () => {
      // The system preset seeded from "Instagram Profile" (jobs-api platform-presets.ts: a circle crop, PNG)
      const INSTAGRAM = {
        id: 'instagram-profile',
        name: 'Instagram Profile',
        is_system: true,
        target_width: 320,
        target_height: 320,
        resize_mode: 'fill',
        output_format: 'png',
        quality: 90,
        circle_crop: true,
        circle_crop_background: '',
      } as Partial<ProcessingPreset>;
      const lastPayload = () =>
        vi.mocked(api.createJob).mock.lastCall?.[0] as Record<string, unknown>;

      beforeEach(() => {
        vi.mocked(api.createJob).mockResolvedValue({ data: makeJob('job-c') } as never);
        useProcessingStore.getState().loadPreset(INSTAGRAM, { sendById: true });
      });

      it('goes with the inline options after an edit', async () => {
        useProcessingStore.getState().setOptions({ quality: 80 });
        await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
        expect(lastPayload()).not.toHaveProperty('preset_id');
        expect(lastPayload()).toMatchObject({
          quality: 80,
          circle_crop: true,
          circle_crop_background: '',
        });
      });

      it('is saved with Save as Preset', async () => {
        vi.mocked(api.createPreset).mockResolvedValueOnce({ data: mockPreset } as never);
        await useProcessingStore.getState().savePreset('My profile photo');
        expect(api.createPreset).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'My profile photo', circle_crop: true }),
        );
      });

      it.each([
        ['Reset', () => useProcessingStore.getState().resetOptions()],
        ['another preset', () => useProcessingStore.getState().loadPreset(mockPreset)],
        ['a lock', () => useProcessingStore.getState().reset()],
      ])('is dropped by %s', async (_what, drop) => {
        drop();
        await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
        expect(lastPayload()).toMatchObject({ circle_crop: false });
      });
    });

    it('a preset loaded without sendById is sent inline', async () => {
      useProcessingStore.getState().loadPreset(mockPreset);
      expect(useProcessingStore.getState().jobPreset).toBeNull();
      // Queued only now: a Once left unused by a failure here would answer the next test's job
      vi.mocked(api.createJob).mockResolvedValueOnce({ data: makeJob('job-i') } as never);
      await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
      const payload = vi.mocked(api.createJob).mock.calls[0][0] as Record<string, unknown>;
      expect(payload).not.toHaveProperty('preset_id');
      expect(payload.target_width).toBe(1080);
    });

    it('stores the new job in activeJobs', async () => {
      const job = makeJob('job-6');
      vi.mocked(api.createJob).mockResolvedValueOnce({ data: job } as never);
      await useProcessingStore.getState().submitJob({ preset_id: 'p-1', image_ids: ['img-1'] });
      expect(useProcessingStore.getState().activeJobs.get('job-6')).toEqual(job);
    });
  });

  describe('fetchJobs', () => {
    it('populates activeJobs from list response', async () => {
      const jobs = [makeJob('j-1'), makeJob('j-2', 'completed')];
      vi.mocked(api.listJobs).mockResolvedValueOnce({
        data: { results: jobs, count: 2, next: null, previous: null },
      } as never);
      await useProcessingStore.getState().fetchJobs();
      const active = useProcessingStore.getState().activeJobs;
      expect(active.size).toBe(2);
      expect(active.get('j-1')).toEqual(jobs[0]);
      expect(active.get('j-2')).toEqual(jobs[1]);
    });

    it('passes batch_id when provided', async () => {
      vi.mocked(api.listJobs).mockResolvedValueOnce({
        data: { results: [], count: 0, next: null, previous: null },
      } as never);
      await useProcessingStore.getState().fetchJobs('batch-99');
      expect(vi.mocked(api.listJobs)).toHaveBeenCalledWith({ batch_id: 'batch-99' });
    });

    it('passes undefined when no batch_id given', async () => {
      vi.mocked(api.listJobs).mockResolvedValueOnce({
        data: { results: [], count: 0, next: null, previous: null },
      } as never);
      await useProcessingStore.getState().fetchJobs();
      expect(vi.mocked(api.listJobs)).toHaveBeenCalledWith(undefined);
    });

    it('keeps the jobs it holds on error', async () => {
      const job = makeJob('j-held', 'running');
      useProcessingStore.setState({ activeJobs: new Map([[job.id, job]]) });
      vi.mocked(api.listJobs).mockRejectedValueOnce(new Error('fail'));
      await useProcessingStore.getState().fetchJobs();
      expect(useProcessingStore.getState().activeJobs.get('j-held')).toEqual(job);
    });
  });

  describe('cancelJob', () => {
    it('flips the job status to cancelled', async () => {
      const job = makeJob('j-7', 'running');
      useProcessingStore.setState({ activeJobs: new Map([[job.id, job]]) });
      vi.mocked(api.cancelJob).mockResolvedValueOnce({ data: {} } as never);
      await useProcessingStore.getState().cancelJob('j-7');
      expect(useProcessingStore.getState().activeJobs.get('j-7')?.status).toBe('cancelled');
    });

    it('is a no-op for an unknown job id', async () => {
      useProcessingStore.setState({ activeJobs: new Map() });
      vi.mocked(api.cancelJob).mockResolvedValueOnce({ data: {} } as never);
      await useProcessingStore.getState().cancelJob('unknown');
      expect(useProcessingStore.getState().activeJobs.size).toBe(0);
    });
  });

  describe('pollJobStatus', () => {
    it('updates activeJobs from the API response', async () => {
      const updated = makeJob('j-8', 'completed');
      vi.mocked(api.getJob).mockResolvedValueOnce({ data: updated } as never);
      const result = await useProcessingStore.getState().pollJobStatus('j-8');
      expect(result).toEqual(updated);
      expect(useProcessingStore.getState().activeJobs.get('j-8')).toEqual(updated);
    });

    it('inserts the job if not previously known', async () => {
      const job = makeJob('j-new', 'pending');
      vi.mocked(api.getJob).mockResolvedValueOnce({ data: job } as never);
      await useProcessingStore.getState().pollJobStatus('j-new');
      expect(useProcessingStore.getState().activeJobs.has('j-new')).toBe(true);
    });
  });

  describe('removeJob', () => {
    it('deletes the job from activeJobs', () => {
      const job = makeJob('j-11');
      useProcessingStore.setState({ activeJobs: new Map([[job.id, job]]) });
      useProcessingStore.getState().removeJob('j-11');
      expect(useProcessingStore.getState().activeJobs.has('j-11')).toBe(false);
    });

    it('is a no-op for an unknown id', () => {
      const job = makeJob('keep');
      useProcessingStore.setState({ activeJobs: new Map([[job.id, job]]) });
      useProcessingStore.getState().removeJob('not-there');
      expect(useProcessingStore.getState().activeJobs.size).toBe(1);
    });
  });

  describe('renameJob', () => {
    it('updates the job name in activeJobs', async () => {
      const original = makeJob('j-12');
      const renamed = { ...original, name: 'New Name' };
      useProcessingStore.setState({ activeJobs: new Map([[original.id, original]]) });
      vi.mocked(api.renameJob).mockResolvedValueOnce({ data: renamed } as never);
      await useProcessingStore.getState().renameJob('j-12', 'New Name');
      expect(useProcessingStore.getState().activeJobs.get('j-12')?.name).toBe('New Name');
    });

    it('does not insert a job that did not exist locally', async () => {
      const renamed = makeJob('j-13', 'pending');
      vi.mocked(api.renameJob).mockResolvedValueOnce({ data: renamed } as never);
      await useProcessingStore.getState().renameJob('j-13', 'whatever');
      expect(useProcessingStore.getState().activeJobs.has('j-13')).toBe(false);
    });
  });

  describe('deleteJob', () => {
    it('removes the job from activeJobs after API success', async () => {
      const job = makeJob('j-14');
      useProcessingStore.setState({ activeJobs: new Map([[job.id, job]]) });
      vi.mocked(api.deleteJob).mockResolvedValueOnce({ data: {} } as never);
      await useProcessingStore.getState().deleteJob('j-14');
      expect(useProcessingStore.getState().activeJobs.has('j-14')).toBe(false);
    });
  });
});
