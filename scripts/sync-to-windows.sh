#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# Mirror this WSL checkout to the Windows test tree (C:\Dev\A1SI-ImagePrep-Community by default). Development only.
#
#   scripts/sync-to-windows.sh               rsync the source
#   scripts/sync-to-windows.sh --dry-run     show what would change (any rsync flag works in the first position)
#   scripts/sync-to-windows.sh --library     also copy the proof library (never deleted on either side; large, incremental)
#   A1SI_WIN_DST=/mnt/d/Dev/A1SI-ImagePrep-Community scripts/sync-to-windows.sh    another destination
#
# WSL is canonical and the only copy with .git. --delete makes the Windows tree a mirror, so edits made there are
# lost: commit from here. What the Windows side builds for itself is never touched: node_modules, .dev (pinned Node,
# launch token, data), build outputs and models/ are excluded from the copy and from the purge.
#
# Text files stay LF (.gitattributes). The Windows scripts (.ps1, .cmd) are made CRLF afterward, because Windows
# PowerShell 5.1 and cmd.exe misparse LF-only files; they are plain ASCII, so no BOM is needed.
#
# A module's part of the mirror is its tools/windows-mirror.sh: options of its own, and what it copies.
# Docs: docs/reference/windows-mirror.md.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/"
DST="${A1SI_WIN_DST:-/mnt/c/Dev/A1SI-ImagePrep-Community/}"
DST="${DST%/}/"

# --delete empties whatever folder this is pointed at, so a mistyped A1SI_WIN_DST must not be able to purge a sibling
# repository or a home folder: the destination has to be a folder under a Windows drive, neither this
# checkout nor above or inside it, and empty or an earlier mirror of this project (its engine/package.json is imageprep-engine's).
case "$DST" in
  /mnt/[a-z]/?*/) ;;
  *)
    echo "error: the destination must be a folder under a Windows drive (/mnt/c/Dev/A1SI-ImagePrep-Community), not $DST" >&2
    exit 1
    ;;
esac
SRC_REAL="$(realpath "$SRC")/"
DST_REAL="$(realpath -m "$DST")/"
if [[ "$DST_REAL" == "$SRC_REAL"* || "$SRC_REAL" == "$DST_REAL"* ]]; then
  echo "error: the destination $DST is this checkout, inside it or above it" >&2
  exit 1
fi
if [[ -d "$DST" && -n "$(ls -A "$DST" 2>/dev/null)" ]] && ! grep -qs '"name": "imageprep-engine"' "${DST}engine/package.json"; then
  echo "error: $DST is not empty and is not a mirror of this project (no engine/package.json of imageprep-engine): refusing to --delete in it" >&2
  exit 1
fi

# A module's file defines `mirror_option_<name>` for an option --<name>, run after the checks and before the copy, and
# adds to MIRROR_AFTER the functions to call after it.
MIRROR_AFTER=()
for part in "${SRC}"engine/*/*/tools/windows-mirror.sh; do
  # shellcheck disable=SC1090  # found on disk
  [[ -f "$part" && "$part" != */node_modules/* ]] && source "$part"
done

SYNC_LIBRARY=0
BEFORE=()
while [[ "${1:-}" == --* ]]; do
  name="${1#--}"
  if [[ "$name" == library ]]; then
    SYNC_LIBRARY=1
  elif declare -F "mirror_option_${name//-/_}" >/dev/null; then
    BEFORE+=("mirror_option_${name//-/_}")
  else
    break
  fi
  shift
done

if ! command -v rsync >/dev/null 2>&1; then
  echo "error: rsync is not installed (sudo apt install rsync)," >&2
  # shellcheck disable=SC2028  # a literal backslash is wanted
  echo "       or run scripts\\windows\\sync-mirror.ps1 from Windows (robocopy, no rsync)" >&2
  exit 1
fi
if [[ ! -d "$(dirname "${DST%/}")" ]]; then
  echo "error: $(dirname "${DST%/}") does not exist: is the Windows drive mounted (ls /mnt/c)?" >&2
  exit 1
fi

for before in ${BEFORE[@]+"${BEFORE[@]}"}; do "$before"; done

# Rooted patterns (/x) are relative to the checkout: of the hidden folders there (.git, .dev, a tool's own) only .github
# goes across. Nothing here is matched by a bare name that a tracked folder
# also uses: desktop/build/ is tracked (icons, hooks), so it is not excluded; dist, coverage, .vitest and .vite are
# never tracked, and engine/packages/*/dist must survive (TypeScript project references read them).
mkdir -p "$DST"
rsync -rlt --delete \
  --include='/.github/' \
  --exclude='/.*/' \
  --exclude='.cache/' \
  --exclude='/models/' \
  --exclude='node_modules/' \
  --exclude='__pycache__/' \
  --exclude='*.pyc' \
  --exclude='*.tsbuildinfo' \
  --exclude='dist/' \
  --exclude='coverage/' \
  --exclude='.vitest/' \
  --exclude='.vite/' \
  --exclude='/desktop/dist-smoke/' \
  --exclude='/desktop/engine-stage/' \
  --exclude='/desktop/release/' \
  --exclude='/e2e/test-reports/' \
  --exclude='/e2e/test-results/' \
  --exclude='/test-results/' \
  --exclude='/e2e/proofs/library/' \
  --exclude='/e2e/proofs/runs/' \
  ${1:+"$1"} \
  "$SRC" "$DST"

case "${1:-}" in -n | --dry-run) echo "dry run: nothing copied"; exit 0 ;; esac

# What a module adds after the copy (.cache is excluded above).
for after in ${MIRROR_AFTER[@]+"${MIRROR_AFTER[@]}"}; do "$after"; done

# The proof library is not in git and the mirror's sync skips it: --library copies it across, adding and updating only
# (nothing is deleted on either side; the library is yours to manage).
if [[ "$SYNC_LIBRARY" == 1 ]]; then
  LIB_SRC="${PROOF_LIBRARY_DIR:-${SRC}e2e/proofs/library}"
  if [[ -d "$LIB_SRC" ]]; then
    mkdir -p "${DST}e2e/proofs/library"
    rsync -rlt --exclude='.api-cache/' "${LIB_SRC%/}/" "${DST}e2e/proofs/library/"
    echo "library: copied ${LIB_SRC%/} -> ${DST}e2e/proofs/library"
  else
    echo "library: none at $LIB_SRC (make proofs-library)"
  fi
fi

# Windows' own scripts: CRLF (idempotent).
while IFS= read -r -d '' f; do
  if ! grep -q $'\r$' "$f"; then
    sed -i 's/$/\r/' "$f"
  fi
done < <(find "${DST}scripts" "${DST}engine" -name node_modules -prune -o \( -name '*.ps1' -o -name '*.cmd' \) -print0)

echo "synced ${SRC} -> ${DST}"
