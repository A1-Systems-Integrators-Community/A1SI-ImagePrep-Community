# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
"""
The SPDX header codemod: scripts/spdx.mjs and scripts/lib/spdx-header.mjs.

- The source tree passes `--check` (the gate `make ci` runs as `make spdx-check`).
- On throwaway git repositories: a header goes after a shebang and before a `'use strict'`, CRLF files stay CRLF, a BOM
  stays first, `--write` is idempotent, `--check` lists what lacks the header and exits 1, and files that must stay
  byte-exact (JSON, fixtures, pinned third-party output) are not touched.
- The lines of a file that follows another project's source (its license, its holders) pass and survive a rewrite.
- The generators put the same header in what they write, so regenerating never drops it.

Run with: `python -m pytest scripts/tests/test_spdx.py -v`.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SPDX = REPO_ROOT / "scripts" / "spdx.mjs"
NODE = shutil.which("node")

# REUSE-IgnoreStart
TAGS = (
    "SPDX-License-Identifier: Apache-2.0",
    "SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC",
    "SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>",
)
# REUSE-IgnoreEnd

pytestmark = pytest.mark.skipif(NODE is None, reason="node is not on PATH")


def spdx(root: Path, flag: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603 - fixed argv
        [NODE, str(SPDX), flag, "--root", str(root)], capture_output=True, text=True, check=False
    )


def make_repo(tmp_path: Path, files: dict[str, bytes]) -> Path:
    root = tmp_path / "repo"
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    git = ["git", "-C", str(root)]
    subprocess.run(["git", "init", "-q", str(root)], check=True)  # noqa: S603, S607
    subprocess.run([*git, "add", "-A"], check=True)  # noqa: S603
    return root


def block(prefix: str) -> str:
    return "\n".join(f"{prefix} {tag}" for tag in TAGS)


def test_the_source_tree_has_the_header_everywhere() -> None:
    result = subprocess.run(["make", "-C", str(REPO_ROOT), "spdx-check"], capture_output=True, text=True, check=False)  # noqa: S603, S607
    assert result.returncode == 0, result.stderr


def test_write_places_the_header_per_file_kind(tmp_path: Path) -> None:
    root = make_repo(
        tmp_path,
        {
            "a.mjs": b"#!/usr/bin/env node\nimport fs from 'node:fs';\n",
            "b.ts": b"'use strict';\nexport const x = 1;\n",
            "c.sh": b"#!/usr/bin/env bash\nset -eu\n",
            "d.yml": b"name: x\n",
            "Makefile": b"all:\n\ttrue\n",
            "e.cmd": b"@echo off\r\necho hi\r\n",
            "f.ps1": b"param()\r\n",
            "g.html": b"<!doctype html>\n<html></html>\n",
            "h.py": b"import os\n",
            "vite.config.ts": b'/// <reference types="vitest/config" />\nexport default {};\n',
        },
    )
    assert spdx(root, "--write").returncode == 0
    read = lambda name: (root / name).read_bytes().decode()  # noqa: E731
    assert read("a.mjs") == "#!/usr/bin/env node\n" + block("//") + "\n\nimport fs from 'node:fs';\n"
    assert read("b.ts") == block("//") + "\n\n'use strict';\nexport const x = 1;\n"
    assert read("c.sh") == "#!/usr/bin/env bash\n" + block("#") + "\n\nset -eu\n"
    assert read("d.yml") == block("#") + "\n\nname: x\n"
    assert read("Makefile").startswith(block("#") + "\n\nall:")
    assert read("e.cmd") == "@echo off\r\n" + block("rem").replace("\n", "\r\n") + "\r\n\r\necho hi\r\n"
    assert read("f.ps1") == block("#").replace("\n", "\r\n") + "\r\n\r\nparam()\r\n"
    assert read("g.html") == "<!--\n" + "\n".join(TAGS) + "\n-->\n\n<!doctype html>\n<html></html>\n"
    assert read("h.py").startswith(block("#") + "\n\nimport os")
    assert read("vite.config.ts").startswith(block("//") + "\n\n/// <reference types=")


def test_write_is_idempotent_and_keeps_line_endings_and_bom(tmp_path: Path) -> None:
    root = make_repo(
        tmp_path,
        {"a.ts": b"export const a = 1;\n", "b.ps1": b"\xef\xbb\xbfparam()\r\n", "c.cmd": b"rem x\r\n"},
    )
    spdx(root, "--write")
    first = {p.name: p.read_bytes() for p in root.iterdir() if p.is_file()}
    assert first["b.ps1"].startswith(b"\xef\xbb\xbf# SPDX-License-Identifier")
    assert b"\r\n" in first["c.cmd"] and b"\n" not in first["c.cmd"].replace(b"\r\n", b"")
    assert spdx(root, "--write").stdout.strip() == "spdx: 0 file(s) written"
    assert {p.name: p.read_bytes() for p in root.iterdir() if p.is_file()} == first
    assert spdx(root, "--check").returncode == 0


def test_check_lists_what_is_missing_and_a_stale_header(tmp_path: Path) -> None:
    stale = block("//").replace("Apache-2.0", "MIT")
    root = make_repo(tmp_path, {"ok.ts": (block("//") + "\n").encode(), "bad.ts": b"export {};\n", "old.ts": (stale + "\n").encode()})
    result = spdx(root, "--check")
    assert result.returncode == 1
    assert "missing bad.ts" in result.stderr
    assert "stale   old.ts" in result.stderr
    assert "ok.ts" not in result.stderr


# REUSE-IgnoreStart
UPSTREAM = (
    "SPDX-FileCopyrightText: Copyright (C) 2000, Example Corporation, all rights reserved.",
    "SPDX-FileCopyrightText: Copyright (C) 2014, Example, Inc, all rights reserved.",
)


def derived(license_line: str = "SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause", ours: str = TAGS[1]) -> str:
    return "\n".join(f"// {tag}" for tag in (license_line, ours, *UPSTREAM, TAGS[2]))


def test_the_notices_of_a_file_that_follows_another_project_are_accepted_and_kept(tmp_path: Path) -> None:
    body = "\n\nexport {};\n"
    root = make_repo(
        tmp_path,
        {
            "derived.ts": (derived() + body).encode(),
            "same-license.ts": (derived(TAGS[0]) + body).encode(),
            "page.html": ("<!--\n" + derived().replace("// ", "") + "\n-->\n").encode(),
        },
    )
    before = {p.name: p.read_bytes() for p in root.iterdir() if p.is_file()}
    assert spdx(root, "--check").returncode == 0
    assert spdx(root, "--write").stdout.strip() == "spdx: 0 file(s) written"
    assert {p.name: p.read_bytes() for p in root.iterdir() if p.is_file()} == before


def test_write_never_drops_another_holders_notice(tmp_path: Path) -> None:
    foreign = "// SPDX-License-Identifier: MIT\n// SPDX-FileCopyrightText: 2014 Somebody\n\nexport {};\n"
    root = make_repo(
        tmp_path,
        {
            # our own line is an old one
            "renewed.ts": (derived(ours="SPDX-FileCopyrightText: 2025 A1 Systems Integrators LLC") + "\n").encode(),
            # their license was put in place of ours, not beside it
            "relicensed.ts": (derived("SPDX-License-Identifier: BSD-3-Clause") + "\n").encode(),
            # a file with its author's header and none of ours
            "foreign.ts": foreign.encode(),
            # the same with its author's contributor line, and one where our line isn't first
            "signed.ts": foreign.replace("\n\n", "\n// SPDX-FileContributor: Somebody\n\n", 1).encode(),
            "ours-second.ts": "\n".join(
                f"// {tag}" for tag in ("SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause", *UPSTREAM, TAGS[1], TAGS[2])
            ).encode(),
        },
    )
    assert spdx(root, "--check").stderr.count("stale") == 5
    spdx(root, "--write")
    assert (root / "renewed.ts").read_text() == derived() + "\n"
    assert (root / "relicensed.ts").read_text() == derived() + "\n"
    head = (root / "foreign.ts").read_text().splitlines()
    assert head[:4] == [
        "// SPDX-License-Identifier: Apache-2.0 AND MIT",
        f"// {TAGS[1]}",
        "// SPDX-FileCopyrightText: 2014 Somebody",
        f"// {TAGS[2]}",
    ]
    signed = (root / "signed.ts").read_text().splitlines()
    assert signed[:5] == [*head[:4], "// SPDX-FileContributor: Somebody"]
    assert (root / "ours-second.ts").read_text() == derived()
    assert spdx(root, "--check").returncode == 0


# REUSE-IgnoreEnd


def test_files_that_must_stay_byte_exact_are_left_alone(tmp_path: Path) -> None:
    kept = {
        "engine/conformance/traces/a.json": b'{"a": 1}\n',
        "engine/conformance/fixtures/x.jpg": b"\x00\x01",
        "engine/packages/auth/src/common-passwords.ts": b"export const COMMON = 'x';\n",
        "engine/notices/texts/x/1-LICENSE": b"Copyright (c) someone\n",
        "package.json": b"{}\n",
        "docs/x.md": b"# x\n",
        ".tool/hooks/h.py": b"import os\n",
        "engine/packages/x/conformance/a.mjs": b"export {};\n",
        "engine/packages/x/notices/n.html": b"<p>x</p>\n",
    }
    root = make_repo(tmp_path, {**kept, "engine/conformance/test/replay.test.ts": b"export {};\n"})
    spdx(root, "--write")
    for name, data in kept.items():
        assert (root / name).read_bytes() == data, name
    assert (root / "engine/conformance/test/replay.test.ts").read_text().startswith(block("//"))


def test_the_generators_write_the_header() -> None:
    for generated in (
        REPO_ROOT / "engine/packages/contract/src/generated/errors.ts",
        REPO_ROOT / "frontend/src/api/contract.generated.ts",
    ):
        head = generated.read_text().splitlines()[:3]
        assert head == [f"// {tag}" for tag in TAGS], generated.name
