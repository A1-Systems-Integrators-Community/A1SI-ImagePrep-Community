# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
The proof suite's manifests (e2e/proofs/manifest; e2e/proofs/README.md).

The library is not in git, so these files are what makes it reproducible and citable: every public source is pinned by
SHA-256 with its origin, author and a free license, and derived files have unique ids. This checks the manifests are whole
and consistent, and that the generated page is the one they produce. No network.

Run with: `python -m pytest scripts/tests/test_proofs_manifest.py -v`.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST = REPO_ROOT / "e2e" / "proofs" / "manifest"
TIERS = {"social", "consumer", "prosumer", "professional"}

FREE = re.compile(r"^(public domain|pd[- ]|cc0|cc[- ]by(?!-nc)|cc[- ]by-sa|attribution|gfdl|no restrictions|released by kodak|nasa media)", re.I)
NOT_FREE = re.compile(r"\b(nc|nd)\b|all rights reserved|non-?free", re.I)


def load(name: str, directory: Path = MANIFEST):
    return json.loads((directory / name).read_text())


def check_sources(sources: list[dict]) -> None:
    assert sources, "sources.json is empty: run make proofs-library"
    ids = [s["id"] for s in sources]
    assert len(ids) == len(set(ids)), "duplicate source ids"
    for s in sources:
        where = s["id"]
        assert re.fullmatch(r"[0-9a-f]{64}", s["sha256"]), f"{where}: no SHA-256 pin"
        assert s["bytes"] > 0, where
        assert s["origin"]["url"].startswith("https://"), f"{where}: origin is not https"
        assert s["licence"].get("name"), f"{where}: no license"
        assert s["licence"].get("author"), f"{where}: no author"
        assert FREE.search(s["licence"]["name"]), f"{where}: license {s['licence']['name']!r} is not one the library allows"
        assert not NOT_FREE.search(s["licence"]["name"].replace("SA", "")), f"{where}: its license forbids a use or a change"
        assert s["tier"] in TIERS, where
        assert s["file"].startswith("sources/"), where


def check_derived(derived: list[dict], sources: list[dict]) -> None:
    ids = [d["id"] for d in derived]
    assert len(ids) == len(set(ids)), "duplicate derived ids"
    known = {s["id"] for s in sources} | set(ids)
    for d in derived:
        assert d["tier"] in TIERS, d["id"]
        assert d["op"], d["id"]
        if "from" in d:
            assert d["from"] in known, f"{d['id']} is made from {d['from']}, which is not in the manifests"
        if "reference" in d:
            assert d["reference"] in known, f"{d['id']}: reference {d['reference']} is unknown"


def test_sources_are_pinned_and_free() -> None:
    check_sources(load("sources.json"))


def test_derived_ids_are_unique_and_based_on_known_files() -> None:
    check_derived(load("derived.json"), load("sources.json"))


def test_the_manifests_are_filled_and_the_index_names_the_groups_of_scenarios() -> None:
    for name in ("sources", "seeds", "derived"):
        assert load(f"{name}.json"), f"{name}.json is empty"
    assert load("buckets.json")["buckets"]
    scenarios = "".join(f.read_text() for f in MANIFEST.parent.glob("*.proof.ts"))
    letters = set(re.findall(r"'([A-Z])\d\d'", scenarios))
    assert letters == set(load("index.json")["groups"])


def test_the_library_is_not_in_git() -> None:
    ignore = (REPO_ROOT / ".gitignore").read_text().splitlines()
    assert "/e2e/proofs/library/" in ignore and "/e2e/proofs/runs/" in ignore
    tracked = subprocess.run(["git", "ls-files", "e2e/proofs/library", "e2e/proofs/runs"], cwd=REPO_ROOT, capture_output=True, text=True, check=True).stdout
    assert tracked.strip() == "", f"library or run files are tracked:\n{tracked[:300]}"


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_generated_page_is_what_the_manifests_produce() -> None:
    if not (REPO_ROOT / "docs" / "proofs").is_dir():
        pytest.skip("no docs/proofs, so there is no page to compare")
    # `--check` writes nothing and needs no node_modules (sharp is loaded only by probe and derive), so this runs on a clean checkout.
    done = subprocess.run(["node", "e2e/proofs/tools/library.mjs", "attribution", "--check"], cwd=REPO_ROOT, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr or done.stdout
