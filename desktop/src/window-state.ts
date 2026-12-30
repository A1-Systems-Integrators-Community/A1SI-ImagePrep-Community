// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The window's size and place, kept between launches in `<userData>/window-state.json`: `{x, y, width, height,
 * maximized}`. Pure and unit tested; `shell.ts` reads it at startup and writes it (debounced) as the window moves.
 * What is read is never trusted: a file edited by hand, or one from a screen that is gone, must still give a window
 * that is on a screen and no smaller than the app can be laid out in.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MIN_SIZE } from './frame';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  /** The window's place; absent when it is to be centered (first launch, or its screen is gone). */
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export const STATE_FILE = 'window-state.json';
/** The size of a first launch. */
export const DEFAULT_SIZE = { width: 1280, height: 860 } as const;
/** Larger than any screen there is: a number past it is a corrupt file, not a window. */
const LARGEST = 20_000;
/**
 * The strip of the window's top that must be on a screen to grab it by (the title bar is the toolbar): all the width
 * given, and half the height (a pixel or two over the edge, as some window managers place it, is still grabbable).
 */
const GRAB = { width: 120, height: 24 } as const;
/** The file is a handful of numbers; anything past this is not ours. */
const LARGEST_FILE = 4096;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The part of `a` that lies within `b`, or null where they do not meet. */
function overlap(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/**
 * The state to open with: the saved one if it is sound, made to fit the screens there are now. `workAreas` are the
 * displays' usable rectangles (`screen.getAllDisplays()`), the first being the primary one.
 */
export function restore(saved: unknown, workAreas: readonly Rect[]): WindowState {
  if (workAreas.length === 0) return { ...DEFAULT_SIZE, maximized: false };
  const primary = workAreas[0];
  // The first launch's size must fit a small screen too (a 1366x768 laptop's work area is about 728 high)
  const fallback: WindowState = {
    width: Math.min(DEFAULT_SIZE.width, Math.max(primary.width, MIN_SIZE.width)),
    height: Math.min(DEFAULT_SIZE.height, Math.max(primary.height, MIN_SIZE.height)),
    maximized: false,
  };
  if (typeof saved !== 'object' || saved === null) return fallback;
  const record = saved as Record<string, unknown>;
  if (!finite(record.width) || !finite(record.height)) return fallback;

  // Where the window was, if its top edge can still be grabbed on a screen that is there now
  let place: { x: number; y: number; area: Rect } | null = null;
  if (finite(record.x) && finite(record.y)) {
    const top: Rect = {
      x: record.x,
      y: record.y,
      width: Math.max(1, Math.min(record.width, LARGEST)),
      height: GRAB.height,
    };
    for (const area of workAreas) {
      const seen = overlap(top, area);
      if (seen !== null && seen.width >= GRAB.width && seen.height >= GRAB.height / 2) {
        place = { x: Math.round(record.x), y: Math.round(record.y), area };
        break;
      }
    }
  }

  // The size is held to the screen it opens on: the one it was left on, else the primary
  const screen = place?.area ?? primary;
  const width = Math.round(
    Math.min(Math.max(record.width, MIN_SIZE.width), Math.min(LARGEST, screen.width)),
  );
  const height = Math.round(
    Math.min(Math.max(record.height, MIN_SIZE.height), Math.min(LARGEST, screen.height)),
  );
  const state: WindowState = { width, height, maximized: record.maximized === true };
  if (place) {
    state.x = place.x;
    state.y = place.y;
  }
  return state;
}

/** The saved state, or what is not there: an unreadable or missing file is a first launch. */
export function load(file: string): unknown {
  try {
    // A regular file of the size it can be: not a link to a device or a pipe, which would read for ever
    const info = lstatSync(file);
    if (!info.isFile() || info.size > LARGEST_FILE) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Writes the state through a temporary file, so a crash never leaves half of one. A failure is not the app's. */
export function save(file: string, state: object): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.part`;
    // Never through a link someone left at the temporary name: it is removed, and created new (`wx`)
    rmSync(part, { force: true });
    writeFileSync(part, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(part, file);
  } catch {
    // What was to be remembered holds until the app ends; the next launch opens at the default.
  }
}
