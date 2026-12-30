// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What a module adds to the option form, with stand-ins for its parts: where they go, that they work on the same form, and
 * that its options are carried with the form's own. The editor and the store are real.
 */
import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { UseFormReturn } from 'react-hook-form';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@/api/endpoints', () => ({
  listPresets: vi.fn(() => Promise.resolve({ data: [] })),
  listPlatformPresets: vi.fn(() => Promise.resolve({ data: [] })),
}));

import { setPageModule, type OptionForm } from '@/modules';
import { settle } from '@/__tests__/settle';
import { useNotificationsStore } from '@/store/notifications';
import { DEFAULT_OPTIONS, useProcessingStore } from '@/store/processing';
import OptionSetEditor, { type OptionSetEditorHandle } from '../OptionSetEditor';

const options = () => useProcessingStore.getState().currentOptions;
const toasts = () => useNotificationsStore.getState().toasts.map((toast) => toast.message);

async function renderEditor() {
  const editor = createRef<OptionSetEditorHandle>();
  render(<OptionSetEditor ref={editor} />);
  await settle();
  return editor;
}

async function check(editor: { current: OptionSetEditorHandle | null }) {
  let valid: boolean | undefined;
  await act(async () => {
    valid = await editor.current?.validate();
  });
  return valid;
}

beforeEach(() => {
  setPageModule({});
  useProcessingStore.getState().reset();
  useNotificationsStore.setState({ toasts: [] });
});

describe('the option form', () => {
  it('has nine sections of its own', async () => {
    await renderEditor();
    const sections = screen
      .getAllByRole('button')
      .filter((button) => button.classList.contains('MuiAccordionSummary-root'));
    expect(sections.map((section) => section.textContent)).toEqual([
      'Output Format & Size',
      'Orientation & Geometry',
      'Exposure & Tone',
      'Color',
      'Sharpening & Noise Reduction',
      'Lens Corrections',
      'Scan & Document Fixes',
      'Watermark & Canvas',
      'Advanced Operations',
    ]);
  });

  it('carries a module’s options with its own, and lets them be sent', async () => {
    const carried = { hatching: true, pencil: 'HB', strokes: { width: 2 } };
    useProcessingStore.setState({ currentOptions: { ...DEFAULT_OPTIONS, ...carried } });
    const editor = await renderEditor();
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '640' } });
    await settle();
    expect(options()).toMatchObject({ target_width: 640, ...carried });
    expect(await check(editor)).toBe(true);
  });

  it('holds a module’s parts: one in Advanced Operations, one after the last section', async () => {
    const Switch = ({ form }: { form: OptionForm }) => {
      const { setValue, watch } = form as unknown as UseFormReturn<{ hatching: boolean }>;
      return (
        <button type="button" onClick={() => setValue('hatching', !watch('hatching'))}>
          {watch('hatching') ? 'On' : 'Off'}
        </button>
      );
    };
    setPageModule({ FormAdvanced: () => <p>More of it</p>, FormSections: Switch });
    await renderEditor();
    const advanced = screen.getByText('Advanced Operations').closest('.MuiAccordion-root');
    expect(advanced).toContainElement(screen.getByText('More of it'));
    const added = screen.getByRole('button', { name: 'Off' });
    expect(advanced).not.toContainElement(added);
    fireEvent.click(added);
    await settle();
    expect(screen.getByRole('button', { name: 'On' })).toBeInTheDocument();
    expect(options()).toHaveProperty('hatching', true);
  });

  it('goes back to a module’s own values on Reset', async () => {
    setPageModule({ options: { read: () => ({ hatching: false }) } });
    useProcessingStore.setState({
      currentOptions: { ...DEFAULT_OPTIONS, ...{ hatching: true, quality: 10 } },
    });
    await renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await settle();
    expect(options()).toEqual({ ...DEFAULT_OPTIONS, hatching: false });
  });

  it('checks an option by a module’s rule, and names it in the module’s word or its own', async () => {
    const strokes = { rule: z.object({ width: z.number().max(10) }), label: 'Strokes' };
    const pencil_grade = { rule: z.string() };
    setPageModule({ options: { read: () => ({}), fields: { strokes, pencil_grade } } });
    useProcessingStore.setState({
      currentOptions: { ...DEFAULT_OPTIONS, ...{ strokes: { width: 50 }, pencil_grade: 4 } },
    });
    const editor = await renderEditor();
    expect(await check(editor)).toBe(false);
    expect(toasts()).toEqual([
      'Strokes and pencil grade hold values that can’t be sent. Pick another preset, or Reset the options.',
    ]);
    // The form's own rules hold beside it
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '0' } });
    expect(await screen.findByText('Use a whole number from 1 to 8192')).toBeInTheDocument();
  });
});
