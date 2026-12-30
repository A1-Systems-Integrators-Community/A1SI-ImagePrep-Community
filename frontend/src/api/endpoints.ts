// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import apiClient from './client';
import type {
  ApiCropMode,
  ResamplingMethod,
  Folder,
  Image,
  OutputImage,
  Batch,
  BatchImage,
  Tag,
  User,
  PlatformPreset,
  ProcessingPreset,
  ProcessingPresetSummary,
  ProcessingJob,
  ProcessingOptions,
  ProcessingHistoryEntry,
  UpscaleEstimate,
  BatchRun,
  PaginatedResponse,
  AiScoreResult,
} from '@/types';

// ── User ──────────────────────────────────────────────────────────────

export function getMe() {
  return apiClient.get<User>('/user/me/');
}

// ── Images ────────────────────────────────────────────────────────────

/**
 * Query parameters of `GET /images/` (`engine/packages/library-api/src/routes/images.ts`).
 * `tags` is a comma-separated list of tag ids: axios would send an array as `tags[]=…`, which the
 * backend doesn't read. There is no page size: the cursor pagination returns 50 per page and has
 * no `page_size` parameter (`engine/packages/library-api/src/pagination.ts`).
 */
export interface ImageListParams {
  cursor?: string;
  folder?: string | null;
  search?: string;
  tags?: string;
  content_type?: string;
  ai_score_min?: number;
  ai_score_max?: number;
  created_after?: string;
  created_before?: string;
}

export function listImages(params?: ImageListParams) {
  // `include_count`: a page is 50, and the screens say how long the whole list is.
  return apiClient.get<PaginatedResponse<Image>>('/images/', {
    params: { ...params, include_count: 'true' },
  });
}

export function getImage(id: string) {
  return apiClient.get<Image>(`/images/${id}/`);
}

export function updateImage(
  id: string,
  data: Partial<Pick<Image, 'notes'>> & { filename?: string; tag_ids?: number[] },
) {
  return apiClient.patch<Image>(`/images/${id}/`, data);
}

export function deleteImage(id: string) {
  return apiClient.delete(`/images/${id}/`);
}

export function getImageBatches(imageId: string) {
  return apiClient.get<Batch[]>(`/images/${imageId}/batches/`);
}

// ── Folders ──────────────────────────────────────────────────────

export function listFolders(params?: { parent?: string | null }) {
  return apiClient.get<Folder[]>('/folders/', { params });
}

export function createFolder(data: { name: string; parent?: string | null }) {
  return apiClient.post<Folder>('/folders/', data);
}

export function getFolder(id: string) {
  return apiClient.get<Folder>(`/folders/${id}/`);
}

export function updateFolder(id: string, data: { name?: string }) {
  return apiClient.patch<Folder>(`/folders/${id}/`, data);
}

export function deleteFolder(id: string) {
  return apiClient.delete(`/folders/${id}/`);
}

export function bulkMoveImages(imageIds: string[], folderId: string | null) {
  return apiClient.post('/images/bulk-move/', { image_ids: imageIds, folder_id: folderId });
}

export function duplicateFolder(id: string, name?: string) {
  return apiClient.post<Folder>(`/folders/${id}/duplicate/`, name ? { name } : {});
}

export function bulkCopyFolders(folderIds: string[], parentId: string | null) {
  return apiClient.post('/folders/bulk-copy/', { folder_ids: folderIds, parent_id: parentId });
}

// ── Batches ───────────────────────────────────────────────────────────

/**
 * Query parameters of `GET /batches/`. `search` reads the name and description and the dates are
 * the batch's own; the picture filters keep batches holding one picture that matches all of them.
 */
export interface BatchListParams extends Pick<
  ImageListParams,
  | 'search'
  | 'tags'
  | 'content_type'
  | 'ai_score_min'
  | 'ai_score_max'
  | 'created_after'
  | 'created_before'
> {
  cursor?: string;
}

export function listBatches(params?: BatchListParams) {
  return apiClient.get<PaginatedResponse<Batch>>('/batches/', {
    params: { ...params, include_count: 'true' },
  });
}

export function createBatch(data: { name: string; description?: string }) {
  return apiClient.post<Batch>('/batches/', data);
}

export function getBatch(id: string) {
  return apiClient.get<Batch>(`/batches/${id}/`);
}

export function updateBatch(id: string, data: Partial<Pick<Batch, 'name' | 'description'>>) {
  return apiClient.patch<Batch>(`/batches/${id}/`, data);
}

export function deleteBatch(id: string) {
  return apiClient.delete(`/batches/${id}/`);
}

export function duplicateBatch(id: string, name?: string) {
  return apiClient.post<Batch>(`/batches/${id}/duplicate/`, name ? { name } : {});
}

export function listBatchImages(batchId: string, params?: { cursor?: string }) {
  return apiClient.get<PaginatedResponse<BatchImage>>(`/batches/${batchId}/images/`, { params });
}

export function addImagesToBatch(batchId: string, imageIds: string[]) {
  return apiClient.post<{ added: number; image_count: number }>(`/batches/${batchId}/images/`, {
    image_ids: imageIds,
  });
}

export function removeImagesFromBatch(batchId: string, imageIds: string[]) {
  return apiClient.delete(`/batches/${batchId}/images/`, { data: { image_ids: imageIds } });
}

export function listBatchRuns(batchId: string) {
  return apiClient.get<BatchRun[]>(`/batches/${batchId}/runs/`);
}

// ── Tags ──────────────────────────────────────────────────────────────

export function listTags() {
  return apiClient.get<Tag[]>('/tags/');
}

export function createTag(data: { name: string; color?: string }) {
  return apiClient.post<Tag>('/tags/', data);
}

// ── Platform Presets ──────────────────────────────────────────────────

export function listPlatformPresets() {
  return apiClient.get<PlatformPreset[]>('/platform-presets/');
}

// ── Processing Presets ────────────────────────────────────────────────

export function listPresets() {
  return apiClient.get<ProcessingPresetSummary[]>('/presets/');
}

/**
 * What a job or preset takes: the processing options without the keys the API reads only
 * (`ProcessingPreset`'s id, owner, system flag and timestamps).
 */
type SentOptions<T> = Omit<T, 'crop_mode' | 'resampling'> & {
  resampling?: ResamplingMethod;
};

export function createPreset(
  data: Partial<
    SentOptions<
      Omit<ProcessingPreset, 'id' | 'organization' | 'is_system' | 'created_at' | 'updated_at'>
    >
  > & { name: string; crop_mode?: ApiCropMode },
) {
  return apiClient.post<ProcessingPreset>('/presets/', data);
}

export function getPreset(id: string) {
  return apiClient.get<ProcessingPreset>(`/presets/${id}/`);
}

export function deletePreset(id: string) {
  return apiClient.delete(`/presets/${id}/`);
}

// ── Processing Jobs ───────────────────────────────────────────────────

export function listJobs(params?: { batch_id?: string; status?: string }) {
  return apiClient.get<PaginatedResponse<ProcessingJob>>('/jobs/', { params });
}

export function createJob(
  data: {
    preset_id?: string;
    image_ids?: string[];
    batch_id?: string;
    crop_mode?: ApiCropMode;
  } & Partial<SentOptions<ProcessingOptions>>,
) {
  return apiClient.post<ProcessingJob>('/jobs/', data);
}

export function getJob(id: string) {
  return apiClient.get<ProcessingJob>(`/jobs/${id}/`);
}

export function getUpscaleEstimate(params: { width: number; height: number; scale: number }) {
  return apiClient.get<UpscaleEstimate>('/jobs/estimate/', { params });
}

export function cancelJob(id: string) {
  return apiClient.post(`/jobs/${id}/cancel/`);
}

export function renameJob(id: string, name: string) {
  return apiClient.patch<ProcessingJob>(`/jobs/${id}/`, { name });
}

export function deleteJob(id: string) {
  return apiClient.delete(`/jobs/${id}/`);
}

export function bulkDeleteJobs(jobIds: string[]) {
  return apiClient.post('/jobs/bulk-delete/', { job_ids: jobIds });
}

// ── Image Outputs ────────────────────────────────────────────────────

export function listImageOutputs(imageId: string) {
  return apiClient.get<OutputImage[]>(`/images/${imageId}/outputs/`);
}

// ── Processing History ───────────────────────────────────────────────

export function getProcessingHistory(imageId: string) {
  return apiClient.get<ProcessingHistoryEntry[]>(`/images/${imageId}/history/`);
}

// ── Downloads ───────────────────────────────────────────────────────

// ── Bulk Operations ─────────────────────────────────────────────────

export function bulkDelete(imageIds: string[]) {
  // At most 500 ids; more is a 400 with a detail that says so.
  return apiClient.post<{ detail: string; deleted_count: number }>('/images/bulk-delete/', {
    image_ids: imageIds,
  });
}

/** Images deleted less than 30 days ago, which can still be restored. */
export function listDeletedImages(cursor?: string) {
  return apiClient.get<PaginatedResponse<Image>>('/images/', {
    params: { is_deleted: 'true', include_count: 'true', cursor },
  });
}

export function restoreImages(imageIds: string[]) {
  // At most 500 ids, as `bulkDelete`.
  return apiClient.post<{ detail: string; restored_count: number }>('/images/bulk-restore/', {
    image_ids: imageIds,
  });
}

// ── AI Scoring ──────────────────────────────────────────────────────

export function scoreImage(imageId: string) {
  return apiClient.post<AiScoreResult>(`/images/${imageId}/score/`);
}
