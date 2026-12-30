#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# refuse-inline-allow.sh <git range>: exit 1 when the range adds a line carrying gitleaks' inline allow marker.
#
# gitleaks skips any line that carries the marker, so a PR could add a secret and the marker on the same line and pass
# Secret Detection. Secret Detection runs this on the PR's range (.github/workflows/gitleaks.yml). Merge commits are read with --remerge-diff, as the scan reads them, so a marker added while resolving a
# conflict counts too. It prints the commit and file of each hit, never the line, which may hold a secret.
set -euo pipefail

range="${1:?usage: refuse-inline-allow.sh <git range>}"
# Built in two parts, so this file doesn't carry the marker it looks for.
marker="gitleaks:"
marker+="allow"

git log -p --full-history --remerge-diff --format='commit %H' "${range}" |
  awk -v marker="${marker}" '
    /^commit [0-9a-f]+$/ { commit = substr($2, 1, 12); in_hunk = 0; next }
    /^diff --git / { in_hunk = 0; next }
    !in_hunk && /^\+\+\+ / { file = substr($0, 5); sub(/^b\//, "", file); next }
    /^@@/ { in_hunk = 1; next }
    in_hunk && /^\+/ && index($0, marker) { printf "%s %s\n", commit, file; hits++ }
    END { exit (hits > 0) }
  '
