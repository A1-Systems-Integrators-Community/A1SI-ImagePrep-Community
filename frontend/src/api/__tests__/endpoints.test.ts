// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock apiClient before importing endpoints
vi.mock('../client', () => ({
  default: {
    get: vi.fn().mockResolvedValue({ data: {} }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
    delete: vi.fn().mockResolvedValue({ data: {} }),
    put: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

import apiClient from '../client';
import * as endpoints from '../endpoints';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const mockDelete = vi.mocked(apiClient.delete);

describe('API endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── Images ────────────────────────────────────────────────────────

  describe('images', () => {
    it('listImages calls GET /images/ with params, asking for the count', async () => {
      const params = { search: 'test' };
      await endpoints.listImages(params);
      expect(mockGet).toHaveBeenCalledWith('/images/', {
        params: { ...params, include_count: 'true' },
      });
    });

    it('getImage calls GET /images/:id/', async () => {
      await endpoints.getImage('img-1');
      expect(mockGet).toHaveBeenCalledWith('/images/img-1/');
    });

    it('deleteImage calls DELETE /images/:id/', async () => {
      await endpoints.deleteImage('img-1');
      expect(mockDelete).toHaveBeenCalledWith('/images/img-1/');
    });

    it('listImages passes every filter as a plain query param, tags comma-separated', async () => {
      const params = {
        folder: 'root',
        search: 'cat',
        tags: '1,2',
        content_type: 'image/jpeg',
        ai_score_min: 0.25,
        ai_score_max: 0.75,
        created_after: '2026-10-01T00:00:00.000Z',
        created_before: '2026-10-31T23:59:59.999Z',
      };
      await endpoints.listImages(params);
      expect(mockGet).toHaveBeenCalledWith('/images/', {
        params: { ...params, include_count: 'true' },
      });
    });

    it('bulkDelete calls POST /images/bulk-delete/ with image IDs', async () => {
      await endpoints.bulkDelete(['img-1', 'img-2']);
      expect(mockPost).toHaveBeenCalledWith('/images/bulk-delete/', {
        image_ids: ['img-1', 'img-2'],
      });
    });
  });

  // ── Batches ───────────────────────────────────────────────────────

  describe('batches', () => {
    it('listBatches calls GET /batches/ with params', async () => {
      const params = { search: 'run' };
      await endpoints.listBatches(params);
      expect(mockGet).toHaveBeenCalledWith('/batches/', {
        params: { ...params, include_count: 'true' },
      });
    });

    it('createBatch calls POST /batches/ with data', async () => {
      const data = { name: 'My Batch', description: 'desc' };
      await endpoints.createBatch(data);
      expect(mockPost).toHaveBeenCalledWith('/batches/', data);
    });

    it('getBatch calls GET /batches/:id/', async () => {
      await endpoints.getBatch('batch-1');
      expect(mockGet).toHaveBeenCalledWith('/batches/batch-1/');
    });

    it('updateBatch calls PATCH /batches/:id/ with data', async () => {
      await endpoints.updateBatch('batch-1', { name: 'Renamed' });
      expect(mockPatch).toHaveBeenCalledWith('/batches/batch-1/', { name: 'Renamed' });
    });

    it('deleteBatch calls DELETE /batches/:id/', async () => {
      await endpoints.deleteBatch('batch-1');
      expect(mockDelete).toHaveBeenCalledWith('/batches/batch-1/');
    });

    it('duplicateBatch calls POST /batches/:id/duplicate/ with empty body', async () => {
      await endpoints.duplicateBatch('batch-1');
      expect(mockPost).toHaveBeenCalledWith('/batches/batch-1/duplicate/', {});
    });

    it('duplicateBatch calls POST /batches/:id/duplicate/ with name', async () => {
      await endpoints.duplicateBatch('batch-1', 'My Copy');
      expect(mockPost).toHaveBeenCalledWith('/batches/batch-1/duplicate/', { name: 'My Copy' });
    });
  });

  // ── Presets ───────────────────────────────────────────────────────

  describe('presets', () => {
    it('listPresets calls GET /presets/', async () => {
      await endpoints.listPresets();
      expect(mockGet).toHaveBeenCalledWith('/presets/');
    });

    it('createPreset calls POST /presets/ with data', async () => {
      const data = { name: 'My Preset' };
      await endpoints.createPreset(data);
      expect(mockPost).toHaveBeenCalledWith('/presets/', data);
    });
  });

  describe('user', () => {
    it('getMe calls GET /user/me/', async () => {
      await endpoints.getMe();
      expect(mockGet).toHaveBeenCalledWith('/user/me/');
    });
  });

  describe('folders', () => {
    it('listFolders calls GET /folders/ with params', async () => {
      await endpoints.listFolders({ parent: 'root' });
      expect(mockGet).toHaveBeenCalledWith('/folders/', { params: { parent: 'root' } });
    });

    it('listFolders without params', async () => {
      await endpoints.listFolders();
      expect(mockGet).toHaveBeenCalledWith('/folders/', { params: undefined });
    });

    it('createFolder calls POST /folders/', async () => {
      await endpoints.createFolder({ name: 'Photos' });
      expect(mockPost).toHaveBeenCalledWith('/folders/', { name: 'Photos' });
    });

    it('getFolder calls GET /folders/:id/', async () => {
      await endpoints.getFolder('f1');
      expect(mockGet).toHaveBeenCalledWith('/folders/f1/');
    });

    it('updateFolder calls PATCH /folders/:id/', async () => {
      await endpoints.updateFolder('f1', { name: 'New' });
      expect(mockPatch).toHaveBeenCalledWith('/folders/f1/', { name: 'New' });
    });

    it('deleteFolder calls DELETE /folders/:id/', async () => {
      await endpoints.deleteFolder('f1');
      expect(mockDelete).toHaveBeenCalledWith('/folders/f1/');
    });

    it('bulkMoveImages calls POST /images/bulk-move/', async () => {
      await endpoints.bulkMoveImages(['i1', 'i2'], 'f1');
      expect(mockPost).toHaveBeenCalledWith('/images/bulk-move/', {
        image_ids: ['i1', 'i2'],
        folder_id: 'f1',
      });
    });

    it('duplicateFolder calls POST /folders/:id/duplicate/ without name', async () => {
      await endpoints.duplicateFolder('f1');
      expect(mockPost).toHaveBeenCalledWith('/folders/f1/duplicate/', {});
    });

    it('duplicateFolder calls POST /folders/:id/duplicate/ with name', async () => {
      await endpoints.duplicateFolder('f1', 'Copy');
      expect(mockPost).toHaveBeenCalledWith('/folders/f1/duplicate/', { name: 'Copy' });
    });

    it('bulkCopyFolders calls POST /folders/bulk-copy/', async () => {
      await endpoints.bulkCopyFolders(['f1'], null);
      expect(mockPost).toHaveBeenCalledWith('/folders/bulk-copy/', {
        folder_ids: ['f1'],
        parent_id: null,
      });
    });
  });

  // ── Images (metadata) ─────────────────────────────────────────────

  describe('image metadata', () => {
    it('updateImage PATCHes /images/:id/ with fields', async () => {
      await endpoints.updateImage('i1', { notes: 'hello' });
      expect(mockPatch).toHaveBeenCalledWith('/images/i1/', { notes: 'hello' });
    });

    it('getImageBatches GETs /images/:id/batches/', async () => {
      await endpoints.getImageBatches('i1');
      expect(mockGet).toHaveBeenCalledWith('/images/i1/batches/');
    });
  });

  // ── Tags ──────────────────────────────────────────────────────────

  describe('tags', () => {
    it('listTags calls GET /tags/', async () => {
      await endpoints.listTags();
      expect(mockGet).toHaveBeenCalledWith('/tags/');
    });

    it('createTag calls POST /tags/ with name and color', async () => {
      await endpoints.createTag({ name: 'New', color: '#fff' });
      expect(mockPost).toHaveBeenCalledWith('/tags/', { name: 'New', color: '#fff' });
    });
  });

  // ── Platform presets ──────────────────────────────────────────────

  describe('platform presets', () => {
    it('listPlatformPresets calls GET /platform-presets/', async () => {
      await endpoints.listPlatformPresets();
      expect(mockGet).toHaveBeenCalledWith('/platform-presets/');
    });
  });

  // ── Processing presets / jobs ─────────────────────────────────────

  describe('processing presets and jobs', () => {
    it('getPreset GETs /presets/:id/', async () => {
      await endpoints.getPreset('p1');
      expect(mockGet).toHaveBeenCalledWith('/presets/p1/');
    });

    it('deletePreset DELETEs /presets/:id/', async () => {
      await endpoints.deletePreset('p1');
      expect(mockDelete).toHaveBeenCalledWith('/presets/p1/');
    });

    it('listJobs GETs /jobs/ with params', async () => {
      await endpoints.listJobs({ batch_id: 'b1' });
      expect(mockGet).toHaveBeenCalledWith('/jobs/', { params: { batch_id: 'b1' } });
    });

    it('createJob POSTs /jobs/ with payload', async () => {
      await endpoints.createJob({ preset_id: 'p1', image_ids: ['i1'] });
      expect(mockPost).toHaveBeenCalledWith('/jobs/', { preset_id: 'p1', image_ids: ['i1'] });
    });

    it('getJob GETs /jobs/:id/', async () => {
      await endpoints.getJob('j1');
      expect(mockGet).toHaveBeenCalledWith('/jobs/j1/');
    });

    it('cancelJob POSTs /jobs/:id/cancel/', async () => {
      await endpoints.cancelJob('j1');
      expect(mockPost).toHaveBeenCalledWith('/jobs/j1/cancel/');
    });

    it('deleteJob DELETEs /jobs/:id/', async () => {
      await endpoints.deleteJob('j1');
      expect(mockDelete).toHaveBeenCalledWith('/jobs/j1/');
    });

    it('renameJob PATCHes /jobs/:id/ with name', async () => {
      await endpoints.renameJob('j1', 'New Name');
      expect(mockPatch).toHaveBeenCalledWith('/jobs/j1/', { name: 'New Name' });
    });

    it('bulkDeleteJobs POSTs /jobs/bulk-delete/ with ids', async () => {
      await endpoints.bulkDeleteJobs(['j1', 'j2']);
      expect(mockPost).toHaveBeenCalledWith('/jobs/bulk-delete/', { job_ids: ['j1', 'j2'] });
    });
  });

  // ── Image outputs / history ──────────────────────────────────────

  describe('outputs and history', () => {
    it('listImageOutputs GETs /images/:id/outputs/', async () => {
      await endpoints.listImageOutputs('i1');
      expect(mockGet).toHaveBeenCalledWith('/images/i1/outputs/');
    });

    it('getProcessingHistory GETs /images/:id/history/', async () => {
      await endpoints.getProcessingHistory('i1');
      expect(mockGet).toHaveBeenCalledWith('/images/i1/history/');
    });
  });

  // ── Batch image membership ───────────────────────────────────────

  describe('batch images', () => {
    it('listBatchImages GETs /batches/:id/images/ with params', async () => {
      await endpoints.listBatchImages('b1', { cursor: 'cur' });
      expect(mockGet).toHaveBeenCalledWith('/batches/b1/images/', { params: { cursor: 'cur' } });
    });

    it('addImagesToBatch POSTs /batches/:id/images/', async () => {
      await endpoints.addImagesToBatch('b1', ['i1']);
      expect(mockPost).toHaveBeenCalledWith('/batches/b1/images/', { image_ids: ['i1'] });
    });

    it('removeImagesFromBatch DELETEs /batches/:id/images/ with data body', async () => {
      await endpoints.removeImagesFromBatch('b1', ['i1', 'i2']);
      expect(mockDelete).toHaveBeenCalledWith('/batches/b1/images/', {
        data: { image_ids: ['i1', 'i2'] },
      });
    });

    it('listBatchRuns GETs /batches/:id/runs/', async () => {
      await endpoints.listBatchRuns('b1');
      expect(mockGet).toHaveBeenCalledWith('/batches/b1/runs/');
    });
  });

  // ── AI scoring ───────────────────────────────────────────────────

  describe('AI scoring', () => {
    it('scoreImage POSTs /images/:id/score/', async () => {
      await endpoints.scoreImage('i1');
      expect(mockPost).toHaveBeenCalledWith('/images/i1/score/');
    });
  });
});
