# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
"""
The U.S. English check: scripts/spelling.mjs.

- The source tree passes it (the gate `make ci` runs as `make spelling-check`).
- On throwaway git repositories: it reads documents, comments, messages, labels and the text between JSX tags, gives the U.S.
  spelling with the file and the line, and leaves names, API values, code spans, third-party texts and U.S. words alone.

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


def test_reads_comments_and_messages_of_every_kind_of_file(tmp_path: Path) -> None:
    code, lines = check(
        tmp_path,
        {
            "a.ts": "// the colour\n/* one\n * grey\n */\nthrow new Error('The job was cancelled.');\nconst t = `a grey ${x}`;\n",
            "b.py": '"""The\nbehaviour."""\nx = 1  # a licence\n',
            "c.yml": "name: Colour checks\n",
            "d.json": '{"reason": "the centre crop"}\n',
            "Makefile": "x: ## Organise it\n",
        },
    )
    assert code == 1
    assert lines == [
        "Makefile:1: Organise -> Organize",
        "a.ts:1: colour -> color",
        "a.ts:3: grey -> gray",
        "a.ts:5: cancelled -> canceled",
        "a.ts:6: grey -> gray",
        "b.py:2: behaviour -> behavior",
        "b.py:3: licence -> license",
        "c.yml:1: Colour -> Color",
        "d.json:1: centre -> center",
    ]


def test_leaves_names_values_and_third_party_text_alone(tmp_path: Path) -> None:
    files = {
        # identifiers, an API value, a library's method, a file name, a code span, a value inside a longer string
        "a.ts": (
            "import { x } from './colour.js';\nconst grey = job.status === 'cancelled' && sharp().greyscale();\n"
            "// `cancelled` is set by TaskCancelled, see colour.ts\n// answers `export-cancelled`\nconst sql = \"where status = 'cancelled' and x\";\n"
            "const t = `at ${centre} of it`;\n"
        ),
        "README.md": "The `licence` key.\n`cancelled` starts a line, and one ends with `cancelled`\nA span that wraps: `licence,\ncentre` here.\n\n\n```ts\nconst colour = 1;\n```\n",
        "b.json": '{"licence": "MIT", "status": "cancelled"}\n',
        "LICENSE": "This licence.\n",
        "engine/notices/texts/x/1-LICENSE": "This licence.\n",
        # U.S. words that look like the others
        "CONTRIBUTING.md": "Raise the noise, exercise, promise, analysis, analyses, cancellation, programmed, reprogrammed, greyhound, called.\n",
    }
    assert check(tmp_path, files) == (0, [])


def test_reads_the_prose_between_code_spans(tmp_path: Path) -> None:
    assert check(tmp_path, {"README.md": "`x` for a colour and `y`.\n"}) == (1, ["README.md:1: colour -> color"])


def test_reads_labels_and_the_text_between_tags(tmp_path: Path) -> None:
    page = (
        "const label = 'Cancelled';\nconst wait = 'Cancelling…';\nconst value = 'cancelled';\n"
        "export const A = () => <p>Export cancelled. No file was written.</p>;\n"
        "export const B = () => (\n  <p>\n    The centre of {name}.\n  </p>\n);\n"
    )
    assert check(tmp_path, {"a.tsx": page}) == (
        1,
        [
            "a.tsx:1: Cancelled -> Canceled",
            "a.tsx:2: Cancelling -> Canceling",
            "a.tsx:4: cancelled -> canceled",
            "a.tsx:7: centre -> center",
        ],
    )
