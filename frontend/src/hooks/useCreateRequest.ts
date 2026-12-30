// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * Whether the menu bar asked this page to create a `kind` (File > New Batch and New Folder arrive as
 * the page's location state), and how to say it has been answered. Answering replaces the history
 * entry, so going back to it doesn't open the dialog again.
 */
export function useCreateRequest(kind: 'batch' | 'folder'): [boolean, () => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const asked = (location.state as { create?: string } | null)?.create === kind;
  const answered = useCallback(() => {
    if (asked) navigate(location.pathname, { replace: true, state: null });
  }, [asked, navigate, location.pathname]);
  return [asked, answered];
}
