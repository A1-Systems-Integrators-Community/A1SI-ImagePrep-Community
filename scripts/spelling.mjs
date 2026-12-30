// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// U.S. English: `node scripts/spelling.mjs` lists the British spellings in the tracked files and their names, each with
// the U.S. one, and exits 1. Third-party texts and the other files of EXEMPT are not read. `--root <dir>` runs it on
// another checkout.
//
// It reads names as well as prose: `jobColourSpace` is three words. It knows the words listed below, not every British
// one: add what is missing. `towards` and `afterwards` are left out, since U.S. writers use them too. A name that is
// somebody else's (a library's value or method) goes in KEPT.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from './spdx.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** British stem -> U.S. stem; any ending may follow. */
const WORDS = {
  aluminium: 'aluminum',
  armour: 'armor',
  artefact: 'artifact',
  behaviour: 'behavior',
  catalogue: 'catalog',
  centre: 'center',
  centring: 'centering',
  colour: 'color',
  defence: 'defense',
  endeavour: 'endeavor',
  favour: 'favor',
  fibre: 'fiber',
  flavour: 'flavor',
  grey: 'gray',
  harbour: 'harbor',
  honour: 'honor',
  humour: 'humor',
  labour: 'labor',
  licenc: 'licens',
  litre: 'liter',
  manoeuvre: 'maneuver',
  metre: 'meter',
  mould: 'mold',
  neighbour: 'neighbor',
  offence: 'offense',
  pretence: 'pretense',
  programme: 'program',
  rigour: 'rigor',
  rumour: 'rumor',
  sceptic: 'skeptic',
  theatre: 'theater',
  vapour: 'vapor',
};
/** Words that are the same in no other form, or whose endings would catch U.S. words. */
const WHOLE = {
  ageing: 'aging',
  enrol: 'enroll',
  focussed: 'focused',
  fulfil: 'fulfill',
  judgement: 'judgment',
  learnt: 'learned',
  maths: 'math',
  practise: 'practice',
  skilful: 'skillful',
  spelt: 'spelled',
  whilst: 'while',
};
/** `-ise` verbs, U.S. `-ize`. Listed one by one, because `raise`, `exercise` and `noise` are U.S. words. */
const IZE =
  'apolog|author|binar|capital|categor|central|character|critic|custom|digit|emphas|equal|final|formal|general|' +
  'hypothes|initial|local|maxim|memor|minim|modern|neutral|normal|optim|organ|parallel|parameter|penal|polar|priorit|' +
  'public|quant|random|raster|rational|real|recogn|regular|sanit|serial|special|stabil|standard|summar|symbol|synchron|' +
  'synthes|token|util|vector|virtual|visual';
/** Verbs that double their `l` only in British English. */
const ELL = 'cancel|channel|dial|equal|fuel|label|level|marshal|model|signal|total|travel|tunnel';

const RULES = [
  [new RegExp(`(${Object.keys(WORDS).join('|')})(?=[a-z]*$)`, 'i'), (w) => WORDS[w]],
  [new RegExp(`^(${Object.keys(WHOLE).join('|')})$`, 'i'), (w) => WHOLE[w]],
  [new RegExp(`(?<=${IZE})is(?=(e|ed|er|ers|es|ing|able|ation|ations)$)`, 'i'), () => 'iz'],
  [/(?<=(anal|catal|paral))ys(?=(e|ed|er|ers|ing)$)/i, () => 'yz'],
  [new RegExp(`(?<=${ELL})l(?=(ed|er|ers|ing|able)$)`, 'i'), () => ''],
];
/** U.S. words with a stem above in them. */
const FINE = /programme(d|r|rs)$|^greyhounds?$/i;

/** The U.S. spelling of a word, or null when it has none of its own. */
export function american(word) {
  if (FINE.test(word)) return null;
  let out = word;
  for (const [re, to] of RULES) {
    out = out.replace(re, (m) => {
      const us = to(m.toLowerCase());
      if (m === m.toUpperCase()) return us.toUpperCase();
      return m[0] === m[0].toUpperCase() ? us[0].toUpperCase() + us.slice(1) : us;
    });
  }
  // `centered`, not `centerd`: the British stem ends in the `e` its endings begin with
  return out === word ? null : out.replace(/(?<=center|maneuver|catalog)(?=[dr]$)/i, 'e');
}

/** Names of others, and the page the proofs write (`e2e/proofs/tools/catalog.mjs`). */
const KEPT = [
  /(['"`])grey16\1/g, // libvips: a 16-bit gray picture
  /\bgrey(?=\.\d|\[)/g, // MUI's palette
  /\bisCancelling\b/g, // Vitest
  /\bcatalogue\.md\b/g,
];
/** Third-party text and names (the proofs' public sources), kept as they are, and data that is no prose. */
const EXEMPT =
  /^(engine\/notices\/texts\/|LICENSE$|LICENSES\/|e2e\/proofs\/manifest\/(buckets|seeds|sources)\.json$|scripts\/spelling\.mjs$|scripts\/tests\/test_spelling\.py$)|(^|\/)(package-lock\.json|common-passwords\.ts|[\w-]+-LICENSE\.txt)$/;

/** `[{line, word, us}]` for the British spellings of a text. */
export function findIn(text) {
  return text.split('\n').flatMap((line, i) => {
    const ours = KEPT.reduce((s, name) => s.replace(name, ' '), line);
    // The words of a name: `TaskCancelled`, `COLOUR_SPACES`
    const words = ours.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) ?? [];
    return words.flatMap((word) => {
      const us = american(word);
      return us ? [{ line: i + 1, word, us }] : [];
    });
  });
}

/** The same for every tracked file of a checkout and its path (line 0), with `file`. */
export function findProblems(root) {
  return trackedFiles(root).flatMap((file) => {
    if (EXEMPT.test(file)) return [];
    const buf = fs.readFileSync(path.join(root, file));
    const found = buf.includes(0) ? [] : findIn(buf.toString('utf8'));
    return [...findIn(file).map((p) => ({ ...p, line: 0 })), ...found].map((p) => ({ file, ...p }));
  });
}

function main(argv) {
  const rootAt = argv.indexOf('--root');
  const problems = findProblems(path.resolve(rootAt >= 0 ? argv[rootAt + 1] : path.join(here, '..')));
  if (!problems.length) {
    console.log('spelling: no British spelling it knows in our files and their names');
    return 0;
  }
  console.error(`spelling: ${problems.length} British spelling(s); this project writes U.S. English`);
  for (const { file, line, word, us } of problems) console.error(`  ${file}:${line}: ${word} -> ${us}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv);
