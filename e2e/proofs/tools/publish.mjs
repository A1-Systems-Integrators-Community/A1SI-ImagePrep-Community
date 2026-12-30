// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Copies a proof run's report into docs/proofs/runs/<run id>.md, beside an index of them all. Only the report goes (text,
 * tables and figures); the processed files and contact sheets stay in the run folder, which is not in git, unless
 * --with-sheets copies the contact sheets (small JPEGs) beside it.
 *
 *   node e2e/proofs/tools/publish.mjs [<run id or folder>] [--with-sheets] [--commit <hash>] [--into <folder>]
 *
 * The default is the newest run, and docs/proofs/ (`--into`, below the repository).
 *
 * `--commit` names the commit a copy was made from, for a run in a copy of the repository without its history (the Windows
 * mirror), whose report says "commit unknown": `git -C <repo> log -1 --format=%h` when the copy was made.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PROOFS, REPO } from './lib/manifest.mjs';

const args = process.argv.slice(2);
const withSheets = args.includes('--with-sheets');
const commitAt = args.indexOf('--commit');
const commit = commitAt >= 0 ? args[commitAt + 1] : undefined;
if (commitAt >= 0 && !/^[0-9a-f]{7,40}$/.test(commit ?? '')) {
  console.error('--commit needs a commit hash (7 to 40 hex digits)');
  process.exit(1);
}
const intoAt = args.indexOf('--into');
const values = [commitAt, intoAt].filter((at) => at >= 0).map((at) => at + 1);
const wanted = args.find((a, i) => !a.startsWith('--') && !values.includes(i));
const RUNS = process.env.PROOF_RUNS_DIR ? path.resolve(process.env.PROOF_RUNS_DIR) : path.join(PROOFS, 'runs');

const runs = fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter((d) => fs.existsSync(path.join(RUNS, d, 'report.json'))).sort() : [];
const id = wanted ? path.basename(wanted) : runs.at(-1);
if (!id || !fs.existsSync(path.join(RUNS, id, 'report.json'))) {
  console.error(`no finished run to publish${wanted ? ` named ${wanted}` : ''} in ${RUNS}`);
  process.exit(1);
}
const dir = path.join(RUNS, id);
const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
let md = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
const OUT = path.resolve(REPO, intoAt >= 0 ? args[intoAt + 1] : 'docs/proofs', 'runs');

fs.mkdirSync(OUT, { recursive: true });
if (withSheets) {
  const sheets = path.join(OUT, id);
  fs.mkdirSync(sheets, { recursive: true });
  for (const f of fs.readdirSync(path.join(dir, 'outputs', 'sheets'))) fs.copyFileSync(path.join(dir, 'outputs', 'sheets', f), path.join(sheets, f));
  md = md.replaceAll('](outputs/sheets/', `](${id}/`);
} else {
  md = md.replace(/!\[before and after\]\(outputs\/sheets\/([^)]+)\)/g, '_Contact sheet `$1`: kept in the run folder, not in git._');
}
md = md.replace(/Library folder: `[^`]*`; manifests: `[^`]*`\./, 'The library folder is not in git.');
if (commit) md = md.replace(/commit unknown( \(uncommitted changes\))?/, `commit ${commit} (run in a copy of it, which has no commit of its own)`);
fs.writeFileSync(path.join(OUT, `${id}.md`), md);

const rows = fs.readdirSync(OUT).filter((f) => f.endsWith('.md') && f !== 'README.md').sort().reverse().map((f) => {
  const text = fs.readFileSync(path.join(OUT, f), 'utf8');
  const head = /^\*\*([^*]+)\*\*: (.*)$/m.exec(text);
  const machine = /\| Machine \| ([^|]*) \|/.exec(text)?.[1]?.split(';')[0] ?? '';
  return `| [${f.replace(/\.md$/, '')}](${f}) | ${head ? head[1] : ''} | ${head ? head[2] : ''} | ${machine} |`;
});
/** Links to the pages of a name that there are, in the folder of the runs' and in those it is in, up to docs/. */
const links = (name) => ['..', '../..'].map((up) => `${up}/${name}`).filter((to) => fs.existsSync(path.join(OUT, to))).map((to) => `[\`${to}\`](${to})`).join(' and ');
const catalogue = links('catalogue.md');
const findings = links('findings.md');
const about = [
  'Each file is the report of one run of the proof suite (`make test-proofs`), published with `make proofs-publish`. Newest first. A run may hold only some of the scenarios (a re-run of one that was fixed, or a check on another platform of the ones whose checks changed): its summary counts what it ran.',
  ...(catalogue ? [`Every scenario is in ${catalogue}.`] : []),
  ...(findings ? [`What the runs found, and what was fixed after them, is in ${findings}.`] : []),
].join(' ');
fs.writeFileSync(path.join(OUT, 'README.md'), ['# Published proof runs', '', about, '', '| Run | Result | Summary | Machine |', '| --- | ------ | ------- | ------- |', ...rows, ''].join('\n'));
console.log(`published ${id}: ${path.relative(REPO, path.join(OUT, `${id}.md`))} (${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.known ?? 0} known open findings, ${report.summary.skipped} skipped)`);
