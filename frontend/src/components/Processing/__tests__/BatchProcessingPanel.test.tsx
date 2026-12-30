// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useImperativeHandle, type Ref } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockOptions: Record<string, unknown> = {};

vi.mock('@/store/processing', () => ({
  useProcessingStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ currentOptions: mockOptions }),
}));

// OptionSetEditor is large; stub it, with the check it hands the panel. The real editor's check is
// OptionSetEditor.validation.test.tsx.
const mockValidate = vi.fn<() => Promise<boolean>>();
vi.mock('../OptionSetEditor', () => ({
  default: function MockEditor({ ref }: { ref?: Ref<{ validate: () => Promise<boolean> }> }) {
    useImperativeHandle(ref, () => ({ validate: mockValidate }));
    return <div data-testid="option-set-editor" />;
  },
}));

import BatchProcessingPanel from '../BatchProcessingPanel';
import { useNotificationsStore } from '@/store/notifications';
import { setPageModule } from '@/modules';
import { settle } from '@/__tests__/settle';

const toasts = () => useNotificationsStore.getState().toasts.map((toast) => toast.message);

describe('BatchProcessingPanel', () => {
  beforeEach(() => {
    setPageModule({});
    mockValidate.mockReset();
    mockValidate.mockResolvedValue(true);
    useNotificationsStore.setState({ toasts: [] });
  });

  it('renders the OptionSetEditor and header', () => {
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={vi.fn()}
      />,
    );
    expect(screen.getByTestId('option-set-editor')).toBeInTheDocument();
    expect(screen.getByText('Processing Options')).toBeInTheDocument();
  });

  it('shows the "Process All (N images)" CTA with image count', () => {
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /process all \(5 images\)/i })).toBeInTheDocument();
  });

  it('uses the singular "image" label when imageCount=1', () => {
    render(
      <BatchProcessingPanel
        imageCount={1}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /process all \(1 image\)/i })).toBeInTheDocument();
  });

  it('disables the button and shows "No images to process" when count=0', () => {
    render(
      <BatchProcessingPanel
        imageCount={0}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={vi.fn()}
      />,
    );
    const btn = screen.getByRole('button', { name: /no images to process/i });
    expect(btn).toBeDisabled();
  });

  it('shows "Processing..." when isSubmitting=true and disables the button', () => {
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting
        hasActiveJob={false}
        onProcessAll={vi.fn()}
      />,
    );
    const btn = screen.getByRole('button', { name: /processing/i });
    expect(btn).toBeDisabled();
  });

  it('shows "Processing..." when hasActiveJob=true', () => {
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob
        onProcessAll={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /processing/i })).toBeDisabled();
  });

  it('fires onProcessAll when the CTA is clicked and the options pass the check', async () => {
    const onProcessAll = vi.fn();
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => expect(onProcessAll).toHaveBeenCalledOnce());
    expect(mockValidate).toHaveBeenCalledOnce();
  });

  it('stays on with invalid options, and a click sends nothing', async () => {
    mockValidate.mockResolvedValue(false);
    const onProcessAll = vi.fn();
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
    const button = screen.getByRole('button', { name: 'Process All (5 images)' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(mockValidate).toHaveBeenCalledOnce();
    await settle();
    expect(onProcessAll).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
  });

  it('sends one job for a second click made before the first one is through', async () => {
    let finish: () => void = () => {};
    const onProcessAll = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
    const button = screen.getByRole('button', { name: /process all/i });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(onProcessAll).toHaveBeenCalledOnce());
    fireEvent.click(button);
    expect(mockValidate).toHaveBeenCalledOnce();

    // Once the job is through, the next click checks again
    await act(async () => finish());
    fireEvent.click(button);
    await waitFor(() => expect(onProcessAll).toHaveBeenCalledTimes(2));
    expect(mockValidate).toHaveBeenCalledTimes(2);
  });

  it('says so when the check fails to run, sends nothing, and lets the next click try again', async () => {
    const crash = new Error('resolver crashed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockValidate.mockRejectedValueOnce(crash);
    const onProcessAll = vi.fn();
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
    const button = screen.getByRole('button', { name: /process all/i });
    fireEvent.click(button);
    await waitFor(() => expect(toasts()).toEqual(['Processing could not start. Try again.']));
    expect(onProcessAll).not.toHaveBeenCalled();
    // The toast names no cause; the console keeps it
    expect(consoleError).toHaveBeenCalledWith('Process All failed', crash);
    consoleError.mockRestore();

    fireEvent.click(button);
    await waitFor(() => expect(onProcessAll).toHaveBeenCalledOnce());
  });

  it('says so when sending the job throws, and keeps the error in the console', async () => {
    const unexpected = new Error('unexpected');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onProcessAll = vi.fn(() => Promise.reject(unexpected));
    render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => expect(toasts()).toEqual(['Processing could not start. Try again.']));
    expect(onProcessAll).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith('Process All failed', unexpected);
    consoleError.mockRestore();
  });

  it('sends nothing when the panel is left before the check is through', async () => {
    let pass: (valid: boolean) => void = () => {};
    mockValidate.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          pass = resolve;
        }),
    );
    const onProcessAll = vi.fn();
    const { unmount } = render(
      <BatchProcessingPanel
        imageCount={5}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    expect(mockValidate).toHaveBeenCalledOnce();
    unmount();
    pass(true);
    await settle();
    expect(onProcessAll).not.toHaveBeenCalled();
  });

  it('takes a large batch', () => {
    renderPanel({ imageCount: 5000 });
    expect(screen.getByRole('button', { name: 'Process All (5000 images)' })).toBeEnabled();
  });

  it('is off while something is wrong with the options, and says what', () => {
    const check = vi.fn(() => ({
      label: 'Choose a pencil',
      details: <p role="note">Hatching needs a pencil.</p>,
    }));
    setPageModule({ useOptionsCheck: check });
    renderPanel({ imageCount: 2 });
    expect(check).toHaveBeenCalledWith(mockOptions);
    expect(screen.getByRole('note')).toHaveTextContent('Hatching needs a pencil.');
    expect(screen.getByRole('button', { name: 'Choose a pencil' })).toBeDisabled();
  });
});

function renderPanel({ imageCount }: { imageCount: number }) {
  render(
    <BatchProcessingPanel
      imageCount={imageCount}
      isSubmitting={false}
      hasActiveJob={false}
      onProcessAll={vi.fn()}
    />,
  );
}
