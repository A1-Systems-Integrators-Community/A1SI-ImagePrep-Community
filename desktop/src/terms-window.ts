// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Shows the licence text in a small window and resolves with the person's answer. Electron glue. Why a window and not a
 * native message box: GTK's message dialog grows to fit its text and does not scroll, and a licence does not fit a laptop
 * screen. Closing it quits.
 */
import { showStatic } from './static-window';
import { termsAction, termsPage, type TermsAction, type TermsWords } from './terms';

export interface TermsWindow {
  answer: Promise<TermsAction>;
  close(): void;
}

export function showTerms(text: string, words: TermsWords, icon?: string): TermsWindow {
  let decide: (action: TermsAction) => void = () => {};
  const answer = new Promise<TermsAction>((resolve) => (decide = resolve));
  const { close } = showStatic({
    partition: 'imageprep-terms',
    title: words.title,
    width: 720,
    height: 640,
    icon,
    html: termsPage(text, words),
    onNavigate: (url) => {
      const action = termsAction(url);
      if (action) decide(action);
    },
    onClosed: () => decide('quit'),
  });
  return { answer, close };
}
