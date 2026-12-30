// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// U.S. English: `node scripts/spelling.mjs` lists the British spellings in the documents, the comments and the text
// people read, each with the U.S. one, and exits 1. `--root <dir>` runs it on another checkout.
//
// It knows the words listed below, not every British one: add what is missing. `towards` and `afterwards` are left out,
// since U.S. writers use them too.
//
// It reads prose, not names: whole documents, and of a source file the comments, the strings of several words, a label
// (one capitalized word) and the text between JSX tags. A `code span`, a lowercase word in quotes of its own and a part
// of a longer name are left alone, so an API value, a library's option and a file's name keep their spelling. It splits
// source by patterns and does not parse it: put a name that it takes for a word in backquotes.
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

/** Third-party text and names (the proofs' public sources), kept as they are, and data that is no prose. */
const EXEMPT =
  /^(engine\/notices\/texts\/|LICENSE$|LICENSES\/|e2e\/proofs\/manifest\/(buckets|seeds|sources)\.json$|scripts\/spelling\.mjs$|scripts\/tests\/test_spelling\.py$)|(^|\/)(package-lock\.json|common-passwords\.ts|[\w-]+-LICENSE\.txt)$/;

const STRINGS = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;
const SLASH = new RegExp(String.raw`\/\*[\s\S]*?\*\/|(?<![:\\])\/\/[^\n]*|${STRINGS}|` + '`(?:[^`\\\\]|\\\\.)*`', 'g');
const HASH = new RegExp(String.raw`"""[\s\S]*?"""|<#[\s\S]*?#>|(?<![\w$&])#[^\n]*|${STRINGS}`, 'g');
const JSON_STRINGS = /"(?:[^"\\\n]|\\.)*"/g;
const PIECES = {
  ...Object.fromEntries(['.ts', '.tsx', '.mts', '.js', '.mjs'].map((ext) => [ext, SLASH])),
  ...Object.fromEntries(['.py', '.sh', '.ps1'].map((ext) => [ext, HASH])),
  '.json': JSON_STRINGS,
};

const isComment = (piece) => /^(\/[/*]|#|<#|""")/.test(piece);
/** A word that stands by itself: no part of a name, a path or a call, and not alone in quotes. */
const WORD = /(?<![\w$/.#@\\=]|["'`](?=[A-Za-z]+["'`\\]))(?:[A-Z]?[a-z]+|[A-Z]+)(?![\w$(]|\.\w|\/\w|=)/g;
/** What of a piece is code: spans in backquotes (one may wrap to the next line) and the values put into a template. */
const CODE = /```[\s\S]*?```|``[^\n]*?``|`[^`\n]+(?:\n[^`\n]+)?`|\$\{[^}]*\}/g;
/** A string that is a label: `'Canceled'`, `'Canceling…'`. */
const LABEL = /^(['"])[A-Z][a-z]+[.…]?\1$/;
/** Text between JSX tags, or between a tag and a value. */
const JSX_TEXT = /(?<=>)\s*[A-Z][^<>{}=;]*(?=[<{])/g;
const blank = (s) => s.replace(/[^\n]/g, ' ');

/** `[{line, word, us}]` for the British spellings of a file's prose. */
export function findIn(text, rel) {
  const ext = path.posix.extname(rel);
  const found = new Map(); // by place: a comment can lie between JSX tags
  // `prose` is as long as what it was made from, so that a place in it is a place in the file
  const read = (prose, at) => {
    for (const m of prose.matchAll(WORD)) {
      const us = american(m[0]);
      const place = at + m.index;
      if (us) found.set(place, { line: text.slice(0, place).split('\n').length, word: m[0], us });
    }
  };
  if (!PIECES[ext]) read(text.replace(CODE, blank), 0);
  for (const { 0: piece, index } of PIECES[ext] ? text.matchAll(PIECES[ext]) : []) {
    const inner = piece.slice(1, -1);
    if (isComment(piece)) read(piece.replace(CODE, blank), index);
    else if (LABEL.test(piece)) read(inner, index + 1);
    // A template with a function in it is a script
    else if (/\s/.test(inner.trim()) && !(piece[0] === '`' && inner.includes('=>')))
      read(piece[0] + inner.replace(CODE, blank) + piece[0], index);
  }
  if (ext === '.tsx') for (const m of text.matchAll(JSX_TEXT)) read(m[0].replace(CODE, blank), m.index);
  return [...found.entries()].sort(([a], [b]) => a - b).map(([, problem]) => problem);
}

/** The same for every tracked text file of a checkout, with `file`. */
export function findProblems(root) {
  return trackedFiles(root).flatMap((file) => {
    if (EXEMPT.test(file)) return [];
    const buf = fs.readFileSync(path.join(root, file));
    return buf.includes(0) ? [] : findIn(buf.toString('utf8'), file).map((p) => ({ file, ...p }));
  });
}

function main(argv) {
  const rootAt = argv.indexOf('--root');
  const problems = findProblems(path.resolve(rootAt >= 0 ? argv[rootAt + 1] : path.join(here, '..')));
  if (!problems.length) {
    console.log('spelling: no British spelling it knows in a document, a comment or a message');
    return 0;
  }
  console.error(`spelling: ${problems.length} British spelling(s); this project writes U.S. English`);
  for (const { file, line, word, us } of problems) console.error(`  ${file}:${line}: ${word} -> ${us}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv);
