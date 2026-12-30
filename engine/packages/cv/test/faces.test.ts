// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Faces and eyes (YuNet on ONNX Runtime): the pinned model, the decoding against OpenCV's own YuNet run, the
// eyes red-eye needs, the face-aware crop, and the accepted differences from the Haar cascades (A-C01, A-C02).
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decode,
  registerEyeDetector,
  removeRedEye,
  resample,
  type Raster,
} from '@imageprep/pixels';
import {
  EYE_BOX_RATIO,
  MAX_EYES,
  YUNET_FILE,
  YUNET_SHA256,
  decodeYunet,
  defaultModelPath,
  detectEyes,
  detectFaces,
  eyeBoxes,
  faceAwareCrop,
  faceCropWindow,
  nms,
  readFaceModel,
  registerCvSteps,
  setFaceModelPath,
} from '../src/index.js';
import { conformance, fixtureBytes, kit } from './helpers.js';

const modelFile = path.resolve(conformance, '../packages/cv/assets', YUNET_FILE);
const load = async (rel: string): Promise<Raster> =>
  (await decode(fixtureBytes(rel), 'srgb')).raster;

interface Detections {
  haar_faces: number[][];
  haar_eyes: number[][];
  yunet_opencv: number[][];
}
const detections = kit['detections'] as Record<string, Detections>;

describe('the model file', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cv-model-'));
  });
  afterEach(() => {
    setFaceModelPath(modelFile);
    rmSync(dir, { recursive: true, force: true });
  });

  it('is the pinned file', () => {
    expect(readFaceModel(modelFile).length).toBe(232589);
    expect(YUNET_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is refused when it is missing or is not the pinned file, and the step fails with a clear message', async () => {
    expect(() => readFaceModel(path.join(dir, 'none.onnx'))).toThrow(/model is missing/);
    const altered = path.join(dir, 'yunet.onnx');
    const bytes = readFileSync(modelFile);
    bytes[1000] = bytes[1000]! ^ 1;
    writeFileSync(altered, bytes);
    expect(() => readFaceModel(altered)).toThrow(/does not match/);
    // a file of another size is refused before it is read whole
    const short = path.join(dir, 'short.onnx');
    writeFileSync(short, bytes.subarray(0, 1000));
    expect(() => readFaceModel(short)).toThrow(/does not match/);
    setFaceModelPath(altered);
    const logs: string[] = [];
    const img = await load('cv/face_portrait_nasa.jpg');
    await expect(detectFaces(img, (m) => logs.push(m))).rejects.toThrow(/does not match/);
    // logged once, then silent
    await expect(detectFaces(img, (m) => logs.push(m))).rejects.toThrow(/does not match/);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/face detection unavailable/);
    setFaceModelPath(path.join(dir, 'none.onnx'));
    await expect(detectFaces(img)).rejects.toThrow(/model is missing/);
    // a copy of the real file works
    const copy = path.join(dir, 'copy.onnx');
    copyFileSync(modelFile, copy);
    setFaceModelPath(copy);
    expect((await detectFaces(img)).length).toBe(1);
  });
});

describe('detection', () => {
  it('finds the face OpenCV finds, to within a few pixels', async () => {
    const [face] = await detectFaces(await load('cv/face_portrait_nasa.jpg'));
    const ref = detections['face_portrait_nasa.jpg']!.yunet_opencv[0]!;
    // OpenCV pads the 410 x 512 input to 416 x 512; this build runs the model at its fixed 640 x 640
    expect(Math.abs(face!.x - ref[0]!)).toBeLessThanOrEqual(3);
    expect(Math.abs(face!.y - ref[1]!)).toBeLessThanOrEqual(3);
    expect(Math.abs(face!.width - ref[2]!)).toBeLessThanOrEqual(4);
    expect(Math.abs(face!.height - ref[3]!)).toBeLessThanOrEqual(4);
    for (let k = 0; k < 5; k++) {
      expect(Math.abs(face!.landmarks[k]![0] - ref[4 + 2 * k]!)).toBeLessThanOrEqual(3);
      expect(Math.abs(face!.landmarks[k]![1] - ref[5 + 2 * k]!)).toBeLessThanOrEqual(3);
    }
    expect(face!.score).toBeGreaterThan(0.9);
  });

  it('finds nothing in a landscape', async () => {
    const hazy = await load('cv/hazy.png');
    expect(await detectFaces(hazy)).toEqual([]);
    expect(await detectEyes(hazy)).toEqual([]);
  });

  it('scales a large image down to the model and the boxes back up, and reads an RGBA image', async () => {
    const small = await load('cv/face_portrait_nasa.jpg');
    const [ref] = await detectFaces(small);
    const big = await resample(small, small.width * 3, small.height * 3, 'lanczos3');
    const [face] = await detectFaces(big);
    expect(Math.abs(face!.x - ref!.x * 3)).toBeLessThanOrEqual(12);
    expect(Math.abs(face!.height - ref!.height * 3)).toBeLessThanOrEqual(15);
    const rgba = new Uint8Array(small.width * small.height * 4);
    const src = small.data as Uint8Array;
    for (let i = 0; i < small.width * small.height; i++) {
      rgba.set(src.subarray(i * 3, i * 3 + 3), i * 4);
      rgba[i * 4 + 3] = 255;
    }
    const withAlpha: Raster = { ...small, channels: 4, data: rgba };
    expect((await detectFaces(withAlpha))[0]!.x).toBe(ref!.x);
  });

  it('finds several faces, the largest first, and eyes from each', async () => {
    const group = await load('cv/redeye_group.png');
    const faces = await detectFaces(group);
    expect(faces).toHaveLength(8);
    for (let i = 1; i < faces.length; i++)
      expect(faces[i - 1]!.width * faces[i - 1]!.height).toBeGreaterThanOrEqual(
        faces[i]!.width * faces[i]!.height,
      );
    expect((await detectEyes(group)).length).toBe(faces.length * 2);
  });
});

describe('the decoding', () => {
  const outputs = (
    cells: Array<{ stride: 8 | 16 | 32; index: number; cls: number; obj: number }>,
  ) => {
    const out: Record<string, { data: Float32Array }> = {};
    for (const s of [8, 16, 32] as const) {
      const n = (640 / s) ** 2;
      out[`cls_${s}`] = { data: new Float32Array(n) };
      out[`obj_${s}`] = { data: new Float32Array(n) };
      out[`bbox_${s}`] = { data: new Float32Array(n * 4) };
      out[`kps_${s}`] = { data: new Float32Array(n * 10) };
    }
    for (const c of cells) {
      out[`cls_${c.stride}`]!.data[c.index] = c.cls;
      out[`obj_${c.stride}`]!.data[c.index] = c.obj;
      out[`bbox_${c.stride}`]!.data.set([0.5, 0.5, Math.log(4), Math.log(5)], c.index * 4);
    }
    return out;
  };

  it('keeps anchors scoring over the threshold: sqrt(cls x obj), clamped to [0, 1]', () => {
    const found = decodeYunet(
      outputs([
        { stride: 8, index: 85, cls: 0.95, obj: 0.95 },
        { stride: 8, index: 86, cls: 2, obj: 1.5 }, // clamped to 1
        { stride: 16, index: 3, cls: 0.5, obj: 0.5 }, // 0.5: under
        { stride: 32, index: 7, cls: -1, obj: 1 }, // negative: 0
      ]),
    );
    expect(found.map((f) => Math.round(f.score * 100))).toEqual([95, 100]);
    // anchor 85 on a 80-column grid: column 5, row 1; center (5 + 0.5) x 8, (1 + 0.5) x 8; width 4 x 8, height 5 x 8
    [5.5 * 8 - 16, 1.5 * 8 - 20, 32, 40].forEach((v, i) =>
      expect(found[0]!.box[i]).toBeCloseTo(v, 4),
    );
  });

  it('suppresses overlapping boxes by score and keeps separate ones', () => {
    const c = (x: number, score: number) => ({
      box: [x, 0, 10, 10] as [number, number, number, number],
      rect: [x, 0, 10, 10] as [number, number, number, number],
      score,
      kps: [],
    });
    const kept = nms([c(0, 0.95), c(2, 0.99), c(40, 0.92), c(5, 0.91), c(60, 0.5)]);
    expect(kept.map((k) => k.rect[0])).toEqual([2, 40]);
    expect(nms([])).toEqual([]);
  });
});

describe('eye boxes', () => {
  const face = (re: [number, number], le: [number, number]) => ({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    score: 1,
    landmarks: [re, le, [0, 0], [0, 0], [0, 0]] as Array<[number, number]>,
  });

  it('are squares of 0.6 x the distance between the eyes, centered on the landmarks, the largest first', () => {
    const boxes = eyeBoxes([face([30, 40], [70, 40]), face([130, 40], [150, 40])], 200, 100);
    expect(boxes[0]).toEqual([
      18,
      28,
      Math.round(EYE_BOX_RATIO * 40),
      Math.round(EYE_BOX_RATIO * 40),
    ]);
    expect(boxes.map((b) => b[2])).toEqual([24, 24, 12, 12]);
  });

  it('leave out eyes off the image, and are at most 20', () => {
    expect(eyeBoxes([face([-40, 40], [-30, 40])], 200, 100)).toEqual([]);
    expect(eyeBoxes([face([-30, 40], [-5, 40])], 200, 100)).toHaveLength(1); // the one partly inside is kept
    expect(eyeBoxes([face([30, 40], [31, 40])], 200, 100)[0]![2]).toBe(1);
    const many = Array.from({ length: 15 }, () => face([30, 40], [70, 40]));
    expect(eyeBoxes(many, 200, 100)).toHaveLength(MAX_EYES);
  });
});

describe('the face-aware crop', () => {
  it('centers on the largest face, clamped to the image; the center crop when there is none', () => {
    const f = { x: 100, y: 200, width: 50, height: 60 };
    expect(faceCropWindow([f], 400, 500, 160, 160)).toEqual({ left: 45, top: 150 });
    expect(faceCropWindow([{ ...f, x: 0, y: 0 }], 400, 500, 160, 160)).toEqual({ left: 0, top: 0 });
    expect(faceCropWindow([{ ...f, x: 390, y: 490 }], 400, 500, 160, 160)).toEqual({
      left: 240,
      top: 340,
    });
    expect(faceCropWindow([], 401, 500, 160, 160)).toEqual({ left: 120, top: 170 });
  });

  it('A-C01: cuts the recorded Haar window, to within a few pixels, and the cropped size exactly', async () => {
    const nasa = await load('cv/face_portrait_nasa.jpg');
    const crop = await faceAwareCrop(nasa, 160, 160);
    expect([crop.width, crop.height]).toEqual([160, 160]);
    // the reference window: the stored Haar face box
    const [hx, hy, hw, hh] = detections['face_portrait_nasa.jpg']!.haar_faces[0]! as [
      number,
      number,
      number,
      number,
    ];
    const py = faceCropWindow(
      [{ x: hx, y: hy, width: hw, height: hh }],
      nasa.width,
      nasa.height,
      160,
      160,
    );
    const ours = faceCropWindow(await detectFaces(nasa), nasa.width, nasa.height, 160, 160);
    expect(Math.abs(ours.left - py.left)).toBeLessThanOrEqual(8);
    expect(Math.abs(ours.top - py.top)).toBeLessThanOrEqual(8);
    // and the crop is that window of the image
    const src = nasa.data as Uint8Array;
    const row = (ours.top * nasa.width + ours.left) * 3;
    expect(Array.from((crop.data as Uint8Array).subarray(0, 12))).toEqual(
      Array.from(src.subarray(row, row + 12)),
    );
    // a target past the image is clamped to it
    const wide = await faceAwareCrop(nasa, 9999, 9999);
    expect([wide.width, wide.height]).toEqual([nasa.width, nasa.height]);
  });
});

describe('where the model is by default', () => {
  it('is beside the source in development and in `assets/` beside a bundle', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cv-default-'));
    try {
      // a bundle: dist/sidecar.mjs with dist/assets/<model>, and no ../assets
      mkdirSync(path.join(dir, 'dist', 'assets'), { recursive: true });
      const bundled = path.join(dir, 'dist', 'assets', YUNET_FILE);
      writeFileSync(bundled, 'x');
      expect(defaultModelPath(pathToFileURL(path.join(dir, 'dist', 'sidecar.mjs')))).toBe(bundled);
      // a worker bundle one folder deeper finds ../assets
      expect(defaultModelPath(pathToFileURL(path.join(dir, 'dist', 'workers', 'w.mjs')))).toBe(
        bundled,
      );
      // the source tree
      expect(defaultModelPath()).toBe(modelFile);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('red-eye', () => {
  const pupils = [
    [232, 132],
    [265, 130],
  ] as const;
  const redness = (r: Raster, x: number, y: number) => {
    const d = r.data as Uint8Array;
    const i = (y * r.width + x) * 3;
    return d[i]! / (d[i + 1]! + d[i + 2]! + 1e-6);
  };

  it('A-C02: corrects both red pupils, where the Haar cascade found one', async () => {
    registerCvSteps(() => {}, registerEyeDetector);
    try {
      const img = await load('cv/face_redeye.png');
      for (const [x, y] of pupils) expect(redness(img, x, y)).toBeGreaterThan(2);
      const out = await removeRedEye(img);
      for (const [x, y] of pupils)
        expect(redness(out, x, y), `pupil at ${x},${y}`).toBeLessThan(0.6);
      // the stored Haar cascade result holds only the eye at about (265, 130)
      expect(detections['face_redeye.png']!.haar_eyes).toHaveLength(1);
    } finally {
      registerEyeDetector(null);
    }
  });

  // The recorder painted a red disc on each eye landmark of OpenCV's YuNet, so the pupils are read there, not at ours.
  // `haarEyes` and `haarPupils`: the cascade's boxes, and the painted pupils whose center is in one
  for (const { name, count, haarEyes, haarPupils } of [
    { name: 'redeye_group.png', count: 16, haarEyes: 8, haarPupils: 6 },
    { name: 'redeye_threequarter.png', count: 2, haarEyes: 0, haarPupils: 0 },
  ]) {
    it(`A-C02: ${name}: corrects every painted pupil`, async () => {
      registerCvSteps(() => {}, registerEyeDetector);
      try {
        const img = await load(`cv/${name}`);
        const faces = detections[name]!.yunet_opencv;
        expect(faces.length).toBeGreaterThan(0);
        // the same faces as OpenCV's own YuNet run (to a few pixels)
        const ours = await detectFaces(img);
        expect(ours).toHaveLength(faces.length);
        const out = await removeRedEye(img);
        let red = 0;
        let fixed = 0;
        let inCascade = 0;
        const boxes = detections[name]!.haar_eyes as [number, number, number, number][];
        expect(boxes).toHaveLength(haarEyes);
        for (const f of faces) {
          for (const k of [0, 1]) {
            const x = Math.round(f[4 + 2 * k]!);
            const y = Math.round(f[5 + 2 * k]!);
            if (redness(img, x, y) > 2) red++;
            if (redness(out, x, y) < 0.6) fixed++;
            if (boxes.some(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h))
              inCascade++;
          }
        }
        expect(inCascade).toBe(haarPupils);
        expect(red).toBe(count);
        expect(fixed, `${fixed} of ${count} pupils corrected`).toBe(count);
      } finally {
        registerEyeDetector(null);
      }
    });
  }

  it('A-C02: leaves a photo with no face as it was', async () => {
    registerCvSteps(() => {}, registerEyeDetector);
    try {
      const img = await load('cv/hazy.png');
      expect(await removeRedEye(img)).toBe(img);
    } finally {
      registerEyeDetector(null);
    }
  });
});
