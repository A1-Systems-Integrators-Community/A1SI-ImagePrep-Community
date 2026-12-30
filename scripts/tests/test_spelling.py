# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
"""
The U.S. English check: scripts/spelling.mjs.

- The source tree passes it (the gate `make ci` runs as `make spelling-check`).
- On throwaway git repositories: it reads documents, comments, messages, names in code and file names, gives the U.S.
  spelling with the file and the line, and leaves libraries' names, third-party texts and U.S. words alone.

Run with: `python -m pytest scripts/tests/test_spelling.py -v`.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SPELLING = REPO_ROOT / "scripts" / "spelling.mjs"
NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="node is not on PATH")


def check(tmp_path: Path, files: dict[str, str]) -> tuple[int, list[str]]:
    root = tmp_path / "repo"
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    subprocess.run(["git", "init", "-q", str(root)], check=True)  # noqa: S603, S607
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)  # noqa: S603, S607
    result = subprocess.run(  # noqa: S603 - fixed argv
        [NODE, str(SPELLING), "--root", str(root)], capture_output=True, text=True, check=False
    )
    return result.returncode, [line.strip() for line in result.stderr.splitlines()[1:]]


def test_the_source_tree_is_in_us_english() -> None:
    result = subprocess.run(["make", "-C", str(REPO_ROOT), "spelling-check"], capture_output=True, text=True, check=False)  # noqa: S603, S607
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("british", "american"),
    [
        ("colour", "color"),
        ("Colours", "Colors"),
        ("LICENCE", "LICENSE"),
        ("licencing", "licensing"),
        ("centred", "centered"),
        ("centring", "centering"),
        ("greyscale", "grayscale"),
        ("accent-coloured", "colored"),
        ("misbehaviour", "misbehavior"),
        ("neighbouring", "neighboring"),
        ("cancelled", "canceled"),
        ("catalogued", "cataloged"),
        ("unlabelled", "unlabeled"),
        ("normalisation", "normalization"),
        ("analysed", "analyzed"),
        ("whilst", "while"),
    ],
)
def test_gives_the_us_spelling(tmp_path: Path, british: str, american: str) -> None:
    word = british.split("-")[-1]
    assert check(tmp_path, {"README.md": f"One\n\nA {british} here.\n"}) == (1, [f"README.md:3: {word} -> {american}"])


def test_reads_every_kind_of_file(tmp_path: Path) -> None:
    code, lines = check(
        tmp_path,
        {
            "a.ts": "// the colour\n/* one\n * grey\n */\nthrow new Error('The job was cancelled.');\n",
            "b.py": '"""The\nbehaviour."""\nx = 1  # a licence\n',
            "c.yml": "name: Colour checks\n",
            "d.json": '{"licence": "the centre crop"}\n',
            "Makefile": "x: ## Organise it\n",
        },
    )
    assert code == 1
    assert lines == [
        "Makefile:1: Organise -> Organize",
        "a.ts:1: colour -> color",
        "a.ts:3: grey -> gray",
        "a.ts:5: cancelled -> canceled",
        "b.py:2: behaviour -> behavior",
        "b.py:3: licence -> license",
        "c.yml:1: Colour -> Color",
        "d.json:1: licence -> license",
        "d.json:1: centre -> center",
    ]


def test_reads_the_words_of_a_name_and_of_a_path(tmp_path: Path) -> None:
    text = "const jobColourSpace = COLOUR_SPACES;\nif (e instanceof TaskCancelled) return 'job_not_cancellable';\n"
    assert check(tmp_path, {"src/grey-to-rgb.ts": text}) == (
        1,
        [
            "src/grey-to-rgb.ts:0: grey -> gray",
            "src/grey-to-rgb.ts:1: Colour -> Color",
            "src/grey-to-rgb.ts:1: COLOUR -> COLOR",
            "src/grey-to-rgb.ts:2: Cancelled -> Canceled",
            "src/grey-to-rgb.ts:2: cancellable -> cancelable",
        ],
    )


def test_leaves_the_names_of_others_and_us_words_alone(tmp_path: Path) -> None:
    files = {
        "a.tsx": "const s = space === 'grey16';\nconst b = { bgcolor: 'grey.900', color: theme.palette.grey[500] };\n<p aria-labelledby={id} />;\n",
        "LICENSE": "This licence.\n",
        "engine/notices/texts/x/1-LICENSE": "This licence.\n",
        "CONTRIBUTING.md": "Raise the noise, exercise, promise, analysis, analyses, cancellation, programmed, reprogrammed, greyhound.\n",
    }
    assert check(tmp_path, files) == (0, [])
