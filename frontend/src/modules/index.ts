// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ComponentType, ReactNode } from 'react';
import type { MenuItemProps } from '@mui/material';
import type { UseFormReturn } from 'react-hook-form';
import type { ZodType } from 'zod';
import type { Image, ProcessingOptions, ProcessingPreset, ProcessingPresetSummary } from '@/types';

/**
 * The page's connection to a module: a folder beside this one with a `module.tsx`, compiled in when it is on disk
 * (`compiled.ts`); nothing is loaded at run time. This interface is the whole of it, and every part is optional: a part
 * that is absent leaves nothing in its place.
 *
 * The page never imports a module's folder (a lint rule). Parts are read while rendering. A part named `use…` is a hook and
 * is called through the functions at the end of this file; the module is set once, before the first render, so the order of
 * hooks never changes.
 */
export interface PageModule {
  // ── The window ──────────────────────────────────────────────────────
  /** Pages of its own, behind the session gate and inside the layout. */
  routes?: readonly { path: string; element: ReactNode }[];
  /** Rows of the sidebar's library list. */
  sidebarRows?: readonly SidebarRow[];
  /** Mounted once in the layout, behind the session gate: its dialogs, its menu commands, what it asks the engine. */
  Frame?: ComponentType;
  /** Inside every page's toolbar, under its title row. */
  Banner?: ComponentType;
  /** At the right end of the status bar. */
  StatusItem?: ComponentType;
  /** What the status bar says on one of its own pages. */
  useScene?: (pathname: string) => readonly string[];

  // ── The library ─────────────────────────────────────────────────────
  /** Drops what it holds of the library, for the lock screen. */
  reset?: () => void;
  /** Drops what holds signed links, after a password change. */
  dropSignedLinks?: () => void;
  /** What else was deleted lately, and the way back. */
  deleted?: () => Promise<readonly DeletedGroup[]>;
  /** What the drop sheet says it takes, in place of the page's own list. */
  DropTypes?: ComponentType;
  /** Added to the question asked before pictures are deleted, with its leading space. */
  deleteNote?: string;
  /** The words for a picture of a file type the page can't show, as it has its own for a TIFF; null for any other. */
  fileTypeWords?: (image: Image) => FileTypeWords | null;
  /** After what the score panel says of a score. */
  ScoreNote?: ComponentType<{ score: number }>;

  // ── What the engine refuses ─────────────────────────────────────────
  /** Words for codes of its own that the shell passes on (`friendlyCode`). */
  messages?: Readonly<Record<string, string>>;
  /** Its words for a request the engine refused, when the refusal is its own to explain. */
  refusal?: (error: unknown) => string | null;

  // ── Processing ──────────────────────────────────────────────────────
  /** Options of its own. */
  options?: OptionParts;
  /** The option form: at the end of Advanced Operations, and after the last section. */
  FormAdvanced?: ComponentType<{ form: OptionForm }>;
  FormSections?: ComponentType<{ form: OptionForm }>;
  /** More of a preset's row in the menu. */
  usePresetRows?: () => PresetRows;
  /** What is wrong with the options as they are, if anything, before a job is sent with them. */
  useOptionsCheck?: (options: ProcessingOptions) => OptionsProblem | null;
  /** Lines about a job's options, after the app's own. */
  jobLines?: (snapshot: Readonly<Record<string, unknown>>) => readonly string[];
  /** What a job did to an output, on the comparison page: rows of the details, and a section after the file changes. */
  AppliedRows?: ComponentType<{ snapshot: Readonly<Record<string, unknown>> }>;
  AppliedSection?: ComponentType<{ snapshot: Readonly<Record<string, unknown>> }>;
}

export interface SidebarRow {
  label: string;
  path: string;
  icon: ReactNode;
  /** The path of the row it stands under. */
  after: string;
}

export interface DeletedGroup {
  /** Its heading, and the section's name for assistive technology. */
  title: string;
  label: string;
  items: readonly {
    id: string;
    name: string;
    purgeAt?: string;
    icon: ReactNode;
    /** Resolves to the toast that says so. */
    restore: () => Promise<string>;
    /** What the toast says when it failed. */
    failed: string;
  }[];
}

export interface FileTypeWords {
  /** The type's name, as the viewer says it. */
  name: string;
  /** What the viewer says until there is a thumbnail to show. */
  pending: string;
  /** What the score panel says, for a type that gets no score. */
  notScored?: string;
}

/**
 * Options beside the app's own, in the same object: a preset holds them, the form's values and a request carry them as they
 * are. The page doesn't know their names; the module that reads or sets one casts to its own type.
 */
export interface OptionParts {
  /** Their values as a preset has them; of an empty preset, the ones to start with. */
  read: (preset: Partial<ProcessingPreset>) => object;
  /** The ones a request words differently. */
  send?: (options: ProcessingOptions) => object;
  /** The form's rule for each, and its name in a message. */
  fields?: Readonly<Record<string, { rule: ZodType; label?: string }>>;
}

/** The form's own functions, for the fields a module adds. */
export type OptionForm = Pick<UseFormReturn<ProcessingOptions>, 'control' | 'watch' | 'setValue'>;

/** A second line under the preset's name, and the row's own properties. */
export type PresetRow = Partial<Omit<MenuItemProps, 'value' | 'children'>> & {
  secondary?: ReactNode;
};
export type PresetRows = (preset: ProcessingPresetSummary) => PresetRow;

/** Shown as the page shows what its own checks find: on the button, and above it. */
export interface OptionsProblem {
  label: string;
  details?: ReactNode;
}

/** Empty until `compiled.ts` (or a test) sets it. */
export let pageModule: PageModule = {};

export function setPageModule(parts: PageModule): void {
  pageModule = parts;
}

const none = () => [];
const plainRows: PresetRows = () => ({});
const noProblem = () => null;

export function useModuleScene(pathname: string): readonly string[] {
  const useScene = pageModule.useScene ?? none;
  return useScene(pathname);
}

export function usePresetRows(): PresetRows {
  const useRows = pageModule.usePresetRows ?? (() => plainRows);
  return useRows();
}

export function useOptionsCheck(options: ProcessingOptions): OptionsProblem | null {
  const useCheck = pageModule.useOptionsCheck ?? noProblem;
  return useCheck(options);
}
