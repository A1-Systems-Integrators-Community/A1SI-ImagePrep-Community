// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import { setPageModule } from '@/modules';
import { apiErrorCode, apiErrorDetail, downloadErrorDetail, refusalDetail } from '../apiError';
import { ShellDownloadError } from '../downloadError';

function httpError(data: unknown): AxiosError {
  const response = {
    status: 400,
    data,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
  } as AxiosResponse;
  return new AxiosError('Request failed', 'ERR', undefined, undefined, response);
}

describe('apiErrorDetail', () => {
  it('returns the API’s detail', () => {
    const err = httpError({ detail: 'Cannot bulk-delete more than 500 images at once.' });
    expect(apiErrorDetail(err)).toBe('Cannot bulk-delete more than 500 images at once.');
  });

  it('is undefined without a string detail, a body or an axios error', () => {
    expect(apiErrorDetail(httpError({ detail: ['a list'] }))).toBeUndefined();
    expect(apiErrorDetail(httpError('<html>'))).toBeUndefined();
    expect(apiErrorDetail(new AxiosError('Network Error'))).toBeUndefined();
    expect(apiErrorDetail(new Error('boom'))).toBeUndefined();
  });
});

describe('refusalDetail', () => {
  it('is a module’s words where the refusal is its own to explain, and nothing for any other', () => {
    const error = httpError({ detail: 'You are not a member.' });
    expect(refusalDetail(error)).toBeNull();
    setPageModule({ refusal: (err) => (err === error ? 'Mine.' : null) });
    expect(refusalDetail(error)).toBe('Mine.');
    expect(refusalDetail(new Error('boom'))).toBeNull();
    setPageModule({});
  });
});

describe('apiErrorCode', () => {
  it('returns the API’s code', () => {
    expect(apiErrorCode(httpError({ detail: 'x', code: 'not_found' }))).toBe('not_found');
  });

  it('is undefined without a string code, a body or an axios error', () => {
    expect(apiErrorCode(httpError({ detail: 'x' }))).toBeUndefined();
    expect(apiErrorCode(httpError({ code: 5 }))).toBeUndefined();
    expect(apiErrorCode(httpError('<html>'))).toBeUndefined();
    expect(apiErrorCode(new AxiosError('Network Error'))).toBeUndefined();
    expect(apiErrorCode(new Error('boom'))).toBeUndefined();
  });
});

describe('downloadErrorDetail', () => {
  it('is the shell’s words, else the API’s', () => {
    expect(downloadErrorDetail(new ShellDownloadError('The disk is full.'))).toBe(
      'The disk is full.',
    );
    expect(downloadErrorDetail(httpError({ detail: 'Batch not found.' }))).toBe('Batch not found.');
    expect(downloadErrorDetail(new Error('boom'))).toBeUndefined();
  });
});
