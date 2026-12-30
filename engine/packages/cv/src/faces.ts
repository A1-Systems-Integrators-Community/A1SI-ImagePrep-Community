// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2017, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: The holders OpenCV's COPYRIGHT file names (engine/notices/texts/opencv/2-COPYRIGHT)
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `decodeYunet` and `nms` are ported from OpenCV 5.1.0: modules/objdetect/src/face_detect.cpp and
// modules/dnn/src/nms.inl.hpp. The notices are in engine/notices/texts/opencv.
//
// Faces and eyes: YuNet (OpenCV Zoo's `face_detection_yunet_2023mar.onnx`, MIT) on ONNX Runtime. The model
// takes a fixed 640 x 640 BGR input: the image is scaled to fit (never up) and padded at the bottom right, and the
// outputs are decoded and suppressed as OpenCV's `FaceDetectorYN` does (score sqrt(cls x obj), boxes and five landmarks
// per anchor, NMS at IoU 0.3). The model file is pinned by SHA-256 and checked before it is loaded; a missing or
// altered file fails the step, logged once. Eyes for red-eye come from the eye
// landmarks: a square of 0.6 x the distance between the eyes, which is the size of the recorded Haar eye boxes on the
// fixtures (kit.json, `detections`).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import { StepError, resample, type Box, type Raster } from '@imageprep/pixels';
import { samples, withSamples } from './planes.js';
import { cropRaster } from './scan.js';

export const YUNET_FILE = 'face_detection_yunet_2023mar.onnx';
/** SHA-256 of the model (the Git LFS object id in opencv/opencv_zoo, checked 2026-12-11). */
export const YUNET_SHA256 = '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4';
/** The model's size in bytes. */
export const YUNET_BYTES = 232589;
const INPUT = 640;
const STRIDES = [8, 16, 32] as const;
/** OpenCV's `FaceDetectorYN::create` defaults. */
export const SCORE_THRESHOLD = 0.9;
export const NMS_THRESHOLD = 0.3;
/** An eye's box side over the distance between the two eye landmarks. */
export const EYE_BOX_RATIO = 0.6;
/** Red-eye corrects at most this many eyes (`_MAX_EYES`). */
export const MAX_EYES = 20;

/**
 * The model beside the source (`../assets`, development and tests), else in `assets/` beside the esbuild bundle
 * (`dist/assets`, which `tools/build.mjs` fills and packaging ships), so a bundled worker needs no call to
 * `setFaceModelPath`.
 */
export function defaultModelPath(from: string | URL = import.meta.url): string {
  const source = fileURLToPath(new URL(`../assets/${YUNET_FILE}`, from));
  return existsSync(source) ? source : fileURLToPath(new URL(`./assets/${YUNET_FILE}`, from));
}

let modelPath = defaultModelPath();
let session: Promise<ort.InferenceSession> | null = null;
let logged = false;

/** Points the detector at another model file (tests; a bundled worker finds its own by `defaultModelPath`); resets the loaded session. */
export function setFaceModelPath(path: string): void {
  modelPath = path;
  session = null;
}

/** The model's bytes, refused unless their SHA-256 is the pinned one. */
export function readFaceModel(path = modelPath): Uint8Array {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new StepError('The face detection model is missing from this installation.');
  }
  // the size first: a file that is not the pinned one is refused before it is read whole
  if (size !== YUNET_BYTES)
    throw new StepError(
      'The face detection model does not match the one this build was made with.',
    );
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new StepError('The face detection model is missing from this installation.');
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== YUNET_SHA256)
    throw new StepError(
      'The face detection model does not match the one this build was made with.',
    );
  return bytes;
}

/** A failure to get the model: forgotten (the next call tries again), logged once, and a step error with fixed text. */
function modelFailed(error: unknown, log?: (message: string) => void): StepError {
  session = null;
  const failure =
    error instanceof StepError
      ? error
      : new StepError('The face detection model could not be loaded.');
  if (!logged) {
    logged = true;
    log?.(`face detection unavailable: ${failure.message}`);
  }
  return failure;
}

async function getSession(log?: (message: string) => void): Promise<ort.InferenceSession> {
  if (!session) {
    try {
      // the bytes are read and checked first: a refusal is thrown here, before any promise is kept
      session = ort.InferenceSession.create(readFaceModel(), {
        executionProviders: ['cpu'],
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
        graphOptimizationLevel: 'all',
      });
    } catch (error) {
      throw modelFailed(error, log);
    }
  }
  try {
    return await session;
  } catch (error) {
    throw modelFailed(error, log);
  }
}

export interface Face {
  /** The box in whole pixels, clipped to the image. */
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  /** Right eye, left eye, nose tip, right and left mouth corner, in image pixels (the subject's right and left). */
  landmarks: Array<[number, number]>;
}

interface Candidate {
  box: [number, number, number, number]; // x, y, w, h (float, model pixels)
  rect: [number, number, number, number]; // the same truncated to int, for NMS
  score: number;
  kps: number[];
}

/** Decode the twelve outputs (cls, obj, bbox, kps per stride) as `FaceDetectorYN::postProcess`. */
export function decodeYunet(
  outputs: Record<string, { data: unknown }>,
  scoreThreshold = SCORE_THRESHOLD,
): Candidate[] {
  const found: Candidate[] = [];
  for (const stride of STRIDES) {
    const cols = INPUT / stride;
    const rows = INPUT / stride;
    const cls = outputs[`cls_${stride}`]!.data as Float32Array;
    const obj = outputs[`obj_${stride}`]!.data as Float32Array;
    const bbox = outputs[`bbox_${stride}`]!.data as Float32Array;
    const kps = outputs[`kps_${stride}`]!.data as Float32Array;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const cs = Math.min(1, Math.max(0, cls[idx]!));
        const os = Math.min(1, Math.max(0, obj[idx]!));
        const score = Math.fround(Math.sqrt(cs * os));
        if (score < scoreThreshold) continue;
        const cx = (c + bbox[idx * 4]!) * stride;
        const cy = (r + bbox[idx * 4 + 1]!) * stride;
        const w = Math.exp(bbox[idx * 4 + 2]!) * stride;
        const h = Math.exp(bbox[idx * 4 + 3]!) * stride;
        const x1 = cx - w / 2;
        const y1 = cy - h / 2;
        const points: number[] = [];
        for (let k = 0; k < 5; k++) {
          points.push(
            (kps[idx * 10 + 2 * k]! + c) * stride,
            (kps[idx * 10 + 2 * k + 1]! + r) * stride,
          );
        }
        found.push({
          box: [x1, y1, w, h],
          rect: [Math.trunc(x1), Math.trunc(y1), Math.trunc(w), Math.trunc(h)],
          score,
          kps: points,
        });
      }
    }
  }
  return found;
}

/** `cv::dnn::NMSBoxes` (eta 1): by score, each box kept unless its IoU with a kept one is over the threshold. */
export function nms(
  cands: Candidate[],
  scoreThreshold = SCORE_THRESHOLD,
  iou = NMS_THRESHOLD,
): Candidate[] {
  const order = cands
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.score > scoreThreshold)
    .sort((a, b) => b.c.score - a.c.score || a.i - b.i);
  const kept: Candidate[] = [];
  for (const { c } of order) {
    let keep = true;
    for (const k of kept) {
      const [ax, ay, aw, ah] = c.rect;
      const [bx, by, bw, bh] = k.rect;
      const ix = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
      const iy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
      const inter = ix * iy;
      const union = aw * ah + bw * bh - inter;
      const overlap = union > 0 ? inter / union : 0;
      if (overlap > iou) {
        keep = false;
        break;
      }
    }
    if (keep) kept.push(c);
  }
  return kept;
}

/** The faces in an image, the largest first; boxes and landmarks in the image's own pixels. */
export async function detectFaces(r: Raster, log?: (message: string) => void): Promise<Face[]> {
  const model = await getSession(log);
  const w = r.width;
  const h = r.height;
  const scale = Math.min(1, INPUT / Math.max(w, h));
  const sw = Math.max(1, Math.min(INPUT, Math.round(w * scale)));
  const sh = Math.max(1, Math.min(INPUT, Math.round(h * scale)));
  let rgb = r;
  if (r.channels === 4) {
    const src = samples(r);
    const out = new Uint8Array(w * h * 3);
    for (let i = 0, j = 0; j < src.length; i += 3, j += 4) {
      out[i] = src[j]!;
      out[i + 1] = src[j + 1]!;
      out[i + 2] = src[j + 2]!;
    }
    rgb = withSamples(r, out, w, h, 3);
  }
  const small = sw === w && sh === h ? rgb : await resample(rgb, sw, sh, 'linear');
  const px = samples(small);
  // NCHW, BGR, 0..255, zero padding
  const plane = INPUT * INPUT;
  const input = new Float32Array(3 * plane);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const s = (y * sw + x) * 3;
      const d = y * INPUT + x;
      input[d] = px[s + 2]!;
      input[plane + d] = px[s + 1]!;
      input[2 * plane + d] = px[s]!;
    }
  }
  const outputs = await model.run({
    [model.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, INPUT, INPUT]),
  });
  const kept = nms(decodeYunet(outputs as Record<string, { data: unknown }>));
  const sx = w / sw;
  const sy = h / sh;
  const faces: Face[] = [];
  for (const k of kept) {
    const x = Math.max(0, Math.trunc(k.box[0] * sx));
    const y = Math.max(0, Math.trunc(k.box[1] * sy));
    const fw = Math.min(Math.trunc(k.box[2] * sx), w - x);
    const fh = Math.min(Math.trunc(k.box[3] * sy), h - y);
    if (fw <= 0 || fh <= 0) continue;
    const landmarks: Array<[number, number]> = [];
    for (let i = 0; i < 5; i++) landmarks.push([k.kps[2 * i]! * sx, k.kps[2 * i + 1]! * sy]);
    faces.push({ x, y, width: fw, height: fh, score: k.score, landmarks });
  }
  return faces.sort((a, b) => b.width * b.height - a.width * a.height);
}

/** Eye boxes [x, y, w, h] from the faces' eye landmarks, the largest first, at most `MAX_EYES`. */
export function eyeBoxes(faces: Face[], width: number, height: number): Box[] {
  const boxes: Box[] = [];
  for (const f of faces) {
    const [re, le] = [f.landmarks[0]!, f.landmarks[1]!];
    const side = Math.max(1, Math.round(EYE_BOX_RATIO * Math.hypot(le[0] - re[0], le[1] - re[1])));
    for (const [ex, ey] of [re, le]) {
      const x = Math.round(ex - side / 2);
      const y = Math.round(ey - side / 2);
      if (x + side <= 0 || y + side <= 0 || x >= width || y >= height) continue;
      boxes.push([x, y, side, side]);
    }
  }
  boxes.sort((a, b) => b[2] * b[3] - a[2] * a[3]);
  return boxes.slice(0, MAX_EYES);
}

/** The eye detector `pixels`' red-eye step calls (`registerEyeDetector`). */
export async function detectEyes(rgb: Raster, log?: (message: string) => void): Promise<Box[]> {
  return eyeBoxes(await detectFaces(rgb, log), rgb.width, rgb.height);
}

/**
 * The window `face_aware_crop` cuts: `cw` x `ch` centered on the largest face's center (the box's own integer
 * half-sizes) and clamped to the image, or the center of the image when there is no face.
 */
export function faceCropWindow(
  faces: ReadonlyArray<Pick<Face, 'x' | 'y' | 'width' | 'height'>>,
  width: number,
  height: number,
  cw: number,
  ch: number,
): { left: number; top: number } {
  if (!faces.length) {
    return { left: Math.floor((width - cw) / 2), top: Math.floor((height - ch) / 2) };
  }
  const f = faces[0]!;
  const fcx = f.x + Math.floor(f.width / 2);
  const fcy = f.y + Math.floor(f.height / 2);
  return {
    left: Math.max(0, Math.min(fcx - Math.floor(cw / 2), width - cw)),
    top: Math.max(0, Math.min(fcy - Math.floor(ch / 2), height - ch)),
  };
}

/**
 * `face_aware_crop`: a `targetWidth` x `targetHeight` crop (clamped to the image) centered on the largest face, or
 * the center crop when there is none. Alpha is kept.
 */
export async function faceAwareCrop(
  r: Raster,
  targetWidth: number,
  targetHeight: number,
  log?: (message: string) => void,
): Promise<Raster> {
  const cw = Math.min(targetWidth, r.width);
  const ch = Math.min(targetHeight, r.height);
  const { left, top } = faceCropWindow(await detectFaces(r, log), r.width, r.height, cw, ch);
  return cropRaster(r, left, top, left + cw, top + ch);
}
