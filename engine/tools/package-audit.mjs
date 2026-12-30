// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What an installed package must NOT contain, and what it must carry. Pure file inspection: no certificate, no network.
//
//   node tools/package-audit.mjs <app folder> [--engine <engine folder>] [--leak <string>]... [--deb <file.deb>]
//
// <app folder> is the whole installed app (the `.app`, `linux-unpacked`, the Windows install folder): the engine, the UI,
// `app.asar` and Electron itself are all scanned. Checks:
//   1. No Python, `.pyc`, torch or OpenCV, no source map, no development file.
//   2. No secret: private keys, known token formats, a build
//      machine's absolute path (`--leak`, repeatable). Every byte of every file is scanned.
//   3. macOS: no executable carries `disable-library-validation`, `allow-dyld-environment-variables` or
//      `get-task-allow`, and every engine Mach-O carries a signature that verifies.
//   4. Windows (long paths): the longest file path under the install folder stays under the limit.
//   5. Linux (the .deb on a minimal system): every shared library the engine's executables need that is not in the
//      package comes from an essential or required Debian package, or one the .deb's Depends names.
//   6. Linux, with --deb: every file it installs is root's and only root can write it.
//   7. Electron's fuses as they are in the built binary, not as electron-builder was asked to set them.
//   8. What the app tells the system it opens: an exported library, and no other file or web address (macOS; Linux with
//      --deb; Windows' is in the registry, which package-check.mjs reads after it has installed the app).
//   9. Who the package says it is, to the system it is installed on: `desktop/build/identity.json`.
//  10. What each module adds (module-hooks.mjs: required files, forbidden text and its own checks).
// Exits 1 on any failure.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { identity } from '../../desktop/tools/modules.mjs';
import { walk } from './fs-walk.mjs';
import { moduleHooks } from './module-hooks.mjs';

export { walk };

/** Who the app is. */
export const IDENTITY = identity();

/** What the modules of this tree add. */
export const MODULE_HOOKS = await moduleHooks();

export const FORBIDDEN_ENTITLEMENTS = [
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.cs.allow-dyld-environment-variables',
  'com.apple.security.get-task-allow',
];

/** Name patterns that never belong in a package. Matched on the file's or folder's own name, lower-cased. */
export const FORBIDDEN_NAMES = [
  [/^python[0-9.]*(\.exe)?$/, 'a Python interpreter'],
  [/\.pyc$|\.pyo$/, 'compiled Python'],
  [/^(torch|cv2|site-packages|__pycache__)$/, 'a Python library'],
  [/\.map$/, "a source map (it names the build machine's paths)"],
  [/^\.env(\..*)?$|^\.dev$|^\.git(ignore|attributes)?$/, 'a development file'],
  [/^sidecar-dev\./, 'the development engine (a port and an account reset)'],
  [/\.(pem|key|p12|pfx|p8|jks|keystore)$|^id_(rsa|ed25519|ecdsa)/, 'a key file'],
  [
    /^profile-secrets\.bin$|^launch-token$|\.sqlite3?$|^sidecar\.lock$/,
    'a profile or runtime file',
  ],
];

/** Text that is a secret, or never ships, wherever it appears. */
export const SECRET_PATTERNS = [
  [
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{64,}/,
    'a private key (a PEM block with its body: a library that only names the header is not one)',
  ],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{50,}\b/, 'a GitHub fine-grained token'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'a Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [
    /--dev-test-port|\/dev-test\/|imageprep development main token/,
    "a part of the development engine's launcher (it never ships)",
  ],
  [/\bSECRET_KEY\s*[:=]\s*['"][A-Za-z0-9_-]{24,}['"]/, 'a configured secret'],
  // What the modules forbid
  ...MODULE_HOOKS.flatMap((hook) => hook.forbidden ?? []),
];

/** What every package's engine folder must hold (relative to it): the natives, the models and the worker bundles. */
export const REQUIRED_FILES = [
  'node_modules/sharp/package.json',
  'node_modules/onnxruntime-node/package.json',
  'node_modules/onnxruntime-common/package.json',
  'dist/models/realesrgan-x4plus.onnx',
  'dist/assets/face_detection_yunet_2023mar.onnx',
  'dist/assets/DejaVuSans.ttf',
  'dist/workers/upscale-upscale.mjs',
  'dist/workers/procs-parse.mjs',
  'dist/workers/tasks-upload.mjs',
  'dist/workers/auth-argon2.mjs',
  'dist/workers/sidecar-pipeline.mjs',
  'notices/THIRD-PARTY-NOTICES.txt',
  'notices/electron/LICENSE',
  'notices/electron/LICENSES.chromium.html',
];

/** The files a package must have: these, and each module's. */
export const requiredFiles = (hooks = MODULE_HOOKS, platform = process.platform) => [
  ...REQUIRED_FILES,
  ...hooks.flatMap((hook) => hook.requiredFiles?.(platform) ?? []),
];

/** The Windows path budget: MAX_PATH is 260, and an install under a long user name needs margin. */
export const PATH_LIMIT = 240;

export function nameProblems(app) {
  const problems = [];
  for (const { full, entry } of walk(app)) {
    const name = entry.name.toLowerCase();
    for (const [pattern, what] of FORBIDDEN_NAMES)
      if (pattern.test(name)) problems.push(`${path.relative(app, full)}: ${what}`);
  }
  return problems;
}

/**
 * Every way a build machine's path can be written in a file: as given, with either slash, with doubled backslashes (a
 * JSON or JavaScript string), each as Latin-1 bytes and as UTF-16LE (a Windows binary's wide strings).
 */
export function leakForms(literal) {
  const plain = new Set([
    literal,
    literal.replaceAll('\\', '/'),
    literal.replaceAll('/', '\\'),
    literal.replaceAll('\\', '\\\\'),
  ]);
  const forms = new Map();
  for (const form of plain) {
    forms.set(form, `"${literal}"`);
    forms.set(Buffer.from(form, 'utf16le').toString('latin1'), `"${literal}" (UTF-16)`);
  }
  return forms;
}

/** Scans one file in chunks (the model and Electron are large) for every pattern and literal. */
export function scanFile(file, literals = []) {
  const found = [];
  const forms = new Map(literals.flatMap((literal) => [...leakForms(literal)]));
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(8 * 2 ** 20);
  // A match can straddle two reads: the last 512 bytes of one are the start of the next.
  let tail = '';
  try {
    for (let position = 0; ;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, position);
      if (read === 0) break;
      const text = tail + buffer.latin1Slice(0, read);
      for (const [pattern, what] of SECRET_PATTERNS) if (pattern.test(text)) found.push(what);
      for (const [form, what] of forms) if (text.includes(form)) found.push(what);
      tail = text.slice(-512);
      position += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return [...new Set(found)];
}

export function secretProblems(app, literals) {
  const problems = [];
  for (const { full, entry } of walk(app)) {
    if (!entry.isFile()) continue;
    for (const what of scanFile(full, literals))
      problems.push(`${path.relative(app, full)}: ${what}`);
  }
  return problems;
}

/** A link must stay inside the package: one that points out (or nowhere) is a way to read or run something else. */
export function linkProblems(app) {
  const problems = [];
  const root = fs.realpathSync(app);
  for (const { full, entry } of walk(app)) {
    if (!entry.isSymbolicLink()) continue;
    let target;
    try {
      target = fs.realpathSync(full);
    } catch {
      problems.push(`${path.relative(app, full)}: a link to nothing`);
      continue;
    }
    if (target !== root && !target.startsWith(root + path.sep))
      problems.push(`${path.relative(app, full)}: a link out of the package (to ${target})`);
  }
  return problems;
}

/** Where macOS keeps Electron's helper apps, each named after the app twice. No Windows install has them. */
const MAC_ONLY = path.join('Contents', 'Frameworks') + path.sep;

/** The longest path a Windows install would have too: that limit is what it is measured for, on every system. */
export function longestPath(app) {
  let longest = { length: 0, file: '' };
  for (const { full } of walk(app)) {
    const rel = path.relative(app, full);
    if (rel.startsWith(MAC_ONLY)) continue;
    if (rel.length > longest.length) longest = { length: rel.length, file: rel };
  }
  return longest;
}

/** Mach-O and fat-binary magic numbers, 32 and 64 bit, both byte orders: the list of desktop/build/after-pack.cjs. */
export const MACHO_MAGICS = [
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
];

const isMachOFile = (file) => {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    if (fs.readSync(fd, head, 0, 4, 0) !== 4) return false;
    return MACHO_MAGICS.includes(head.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
};

const isElf = (file) => {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    return fs.readSync(fd, head, 0, 4, 0) === 4 && head.toString('latin1') === '\x7fELF';
  } finally {
    fs.closeSync(fd);
  }
};

/** What Electron writes before its fuses (`@electron/fuses`): then the version, how many there are, and '0' or '1' each. */
const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';

/** The fuses this app depends on (`desktop/electron-builder.cjs`), by their place in the wire. */
export const FUSES = [
  [0, 'runAsNode', false],
  [2, 'enableNodeOptionsEnvironmentVariable', false],
  [3, 'enableNodeCliInspectArguments', false],
  [4, 'enableEmbeddedAsarIntegrityValidation', true],
  [5, 'onlyLoadAppFromAsar', true],
  [7, 'grantFileProtocolExtraPrivileges', false],
];

/** The fuse wire of every binary that has one: one for each architecture. */
export function fuseWires(file) {
  const data = fs.readFileSync(file);
  const wires = [];
  for (let at = data.indexOf(FUSE_SENTINEL); at >= 0; at = data.indexOf(FUSE_SENTINEL, at + 1)) {
    const start = at + FUSE_SENTINEL.length;
    wires.push({
      version: data[start],
      fuses: data.latin1Slice(start + 2, start + 2 + (data[start + 1] ?? 0)),
    });
  }
  return wires;
}

/** Electron's binary is by far the largest file that isn't data; smaller ones hold no fuses. */
const ELECTRON_MIN_BYTES = 30 * 2 ** 20;

export function fuseProblems(app, minBytes = ELECTRON_MIN_BYTES) {
  const problems = [];
  let found = 0;
  for (const { full, entry } of walk(app)) {
    if (!entry.isFile() || fs.statSync(full).size < minBytes) continue;
    for (const { version, fuses } of fuseWires(full)) {
      found += 1;
      const name = path.relative(app, full);
      if (version !== 1) problems.push(`${name}: fuses of version ${version}, which nobody reads`);
      else
        for (const [at, fuse, wanted] of FUSES)
          if (fuses[at] !== (wanted ? '1' : '0'))
            problems.push(`${name}: ${fuse} is ${wanted ? 'off' : 'on'}`);
    }
  }
  if (found === 0) problems.push('no Electron binary with fuses');
  return problems;
}

const LIBRARY_TYPE = 'com.a1si.imageprep.library';

/** `info`: the app's Info.plist. A type of its own for `.imageprep`, plain data, and nothing else. */
export function macTypeProblems(info) {
  const problems = [];
  if (info.CFBundleURLTypes) problems.push('it opens web addresses (CFBundleURLTypes)');
  const documents = info.CFBundleDocumentTypes ?? [];
  const opened = documents.flatMap((type) => [
    ...(type.LSItemContentTypes ?? []),
    ...(type.CFBundleTypeExtensions ?? []),
  ]);
  if (opened.join() !== LIBRARY_TYPE) problems.push(`it opens ${opened.join(', ') || 'nothing'}`);
  const types = [
    ...(info.UTExportedTypeDeclarations ?? []),
    ...(info.UTImportedTypeDeclarations ?? []),
  ];
  const [own] = types;
  const said = [
    own?.UTTypeIdentifier,
    own?.UTTypeConformsTo,
    own?.UTTypeTagSpecification?.['public.filename-extension'],
  ];
  if (types.length !== 1 || said.join('|') !== `${LIBRARY_TYPE}|public.data|imageprep`)
    problems.push(`the types it makes known are ${JSON.stringify(types)}`);
  return problems;
}

export const infoOf = (app) =>
  JSON.parse(
    execFileSync(
      'plutil',
      ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')],
      { encoding: 'utf8' },
    ),
  );

const differing = (said) =>
  said
    .filter(([, found, wanted]) => found !== wanted)
    .map(([what, found]) => `${what} is ${found ?? 'missing'}`);

/** `info`: the app's Info.plist. */
export const macIdentityProblems = (info, own = IDENTITY) =>
  differing([
    ['its identifier', info.CFBundleIdentifier, own.appId],
    ['its name', info.CFBundleName, own.name],
    ['its name in the Finder', info.CFBundleDisplayName, own.name],
    ['its rank', info.CFBundleDocumentTypes?.[0]?.LSHandlerRank, own.macFileRank],
  ]);

/** `packageName`: the .deb's; `entry`: the .desktop file it installs. */
export const debIdentityProblems = (packageName, entry, own = IDENTITY) => {
  const values = entryValues(entry);
  return differing([
    ['its package', packageName, own.linuxName],
    ['its name', values.get('Name'), own.name],
    ['its window', values.get('StartupWMClass'), own.linuxName],
    // Quoted where the name has a space
    [
      'its program',
      values.get('Exec')?.replaceAll('"', ''),
      `/opt/${own.name}/${own.linuxName} %f`,
    ],
  ]);
};

const entryValues = (entry) =>
  new Map(
    entry
      .split('\n')
      .map((line) => /^([A-Za-z]+)=(.*)$/.exec(line))
      .filter(Boolean)
      .map(([, key, value]) => [key, value]),
  );

/** `entry`: the .desktop file the .deb installs. */
export function desktopEntryProblems(entry) {
  const problems = [];
  const values = entryValues(entry);
  if (values.get('MimeType') !== 'application/x-imageprep-library;')
    problems.push(`it opens ${values.get('MimeType') ?? 'nothing'}`);
  // One file, and no switch: the sandbox stays on
  if (!/^\S+ %f$/.test((values.get('Exec') ?? '').replace(/^"[^"]*"/, 'app')))
    problems.push(`it is started as ${values.get('Exec')}`);
  return problems;
}

/** `xml`: the type the .deb makes known to the system. */
export function mimeProblems(xml) {
  const types = [...xml.matchAll(/<mime-type type="([^"]*)"/g)].map(([, type]) => type);
  const globs = [...xml.matchAll(/<glob pattern="([^"]*)"/g)].map(([, glob]) => glob);
  const said = `${types.join()} ${globs.join()}`;
  return said === 'application/x-imageprep-library *.imageprep' ? [] : [`it makes known ${said}`];
}

const CLASSES = 'HKCU\\Software\\Classes';

/** A key's own value in the registry, or null when it isn't there. */
function registryValue(key) {
  const read = spawnSync('reg', ['query', key, '/ve'], { encoding: 'utf8' });
  return read.status === 0 ? (/REG_SZ\s+(.*?)\s*$/m.exec(read.stdout)?.[1] ?? '') : null;
}

export const windowsTypes = (value = registryValue) => ({
  type: value(`${CLASSES}\\.imageprep`),
  command: value(`${CLASSES}\\${IDENTITY.windowsFileType}\\shell\\open\\command`),
});

/** What a silent (per-user) install left: the app by its own name, and the one type, opened by it with the file alone. */
export function windowsTypeProblems({ type, command }, executable) {
  const problems = [];
  if (path.win32.basename(executable) !== `${IDENTITY.name}.exe`)
    problems.push(`its program is ${executable}`);
  if (type !== IDENTITY.windowsFileType) problems.push(`.imageprep is ${type}`);
  if (command?.toLowerCase() !== `"${executable}" "%1"`.toLowerCase())
    problems.push(`it is opened by ${command}`);
  return problems;
}

/** Entitlement keys a signed Mach-O carries (empty when unsigned or none). */
export function entitlementsOf(file) {
  const run = spawnSync('codesign', ['-d', '--entitlements', ':-', file], { encoding: 'utf8' });
  const text = `${run.stdout}${run.stderr}`;
  return [...text.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);
}

export function codesignVerifies(file) {
  return spawnSync('codesign', ['--verify', '--strict', file], { encoding: 'utf8' }).status === 0;
}

/** `tools` replaces `codesign` in tests, which build a deliberately bad package on any OS. */
export function macProblems(
  app,
  engine,
  tools = { entitlements: entitlementsOf, verifies: codesignVerifies },
) {
  const problems = [];
  for (const { full, entry } of walk(app)) {
    if (!entry.isFile() || !isMachOFile(full)) continue;
    for (const key of tools.entitlements(full))
      if (FORBIDDEN_ENTITLEMENTS.includes(key))
        problems.push(`${path.relative(app, full)}: ${key}`);
    if (engine && full.startsWith(engine)) {
      if (!tools.verifies(full))
        problems.push(`${path.relative(app, full)}: signature does not verify`);
    }
  }
  return problems;
}

/** Libraries the engine's ELF files load from the system: `ldd`, minus what the package carries. */
export function linuxLibraries(engine) {
  const needed = new Map();
  for (const { full, entry } of walk(engine)) {
    if (!entry.isFile() || !isElf(full)) continue;
    const ldd = spawnSync('ldd', [full], { encoding: 'utf8' });
    for (const line of ldd.stdout.split('\n')) {
      const missing = /^\s*(\S+) => not found/.exec(line);
      if (missing) needed.set(missing[1], `${path.relative(engine, full)} (not found)`);
      const found = /^\s*(\S+) => (\/.+?) \(0x[0-9a-f]+\)\s*$/.exec(line);
      if (found && !found[2].startsWith(engine)) needed.set(found[2], path.relative(engine, full));
    }
  }
  return needed;
}

/** What this machine's dpkg says; replaced in tests. */
export const dpkgTools = {
  libraries: linuxLibraries,
  depends(debFile) {
    return execFileSync('dpkg-deb', ['-f', debFile, 'Depends'], { encoding: 'utf8' })
      .split(/[,|]/)
      .map((d) => d.trim().split(/[\s(]/)[0])
      .filter(Boolean);
  },
  /** The .deb's file list, as `tar -tv` writes it: mode, owner/group, size, date, time, path. */
  contents(debFile) {
    return execFileSync('dpkg-deb', ['--contents', debFile], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  },
  packageName(debFile) {
    return execFileSync('dpkg-deb', ['-f', debFile, 'Package'], { encoding: 'utf8' }).trim();
  },
  /** The .desktop file the .deb installs. */
  desktopEntry(debFile) {
    const tar = execFileSync('dpkg-deb', ['--fsys-tarfile', debFile], { maxBuffer: 2 ** 31 - 1 });
    const wanted = ['-xO', '--wildcards', './usr/share/applications/*.desktop'];
    return execFileSync('tar', wanted, { input: tar, encoding: 'utf8' });
  },
  /** The file type the .deb makes known. */
  mimeType(debFile) {
    const tar = execFileSync('dpkg-deb', ['--fsys-tarfile', debFile], { maxBuffer: 2 ** 31 - 1 });
    const wanted = ['-xO', '--wildcards', './usr/share/mime/packages/*.xml'];
    return execFileSync('tar', wanted, { input: tar, encoding: 'utf8' });
  },
  /** The Debian package that owns a file, or null when none does. */
  owner(file) {
    const owned = spawnSync('dpkg', ['-S', fs.realpathSync(file)], { encoding: 'utf8' });
    return owned.stdout.split(':')[0]?.trim() || null;
  },
  /** `Priority` and `Essential` of an installed package. */
  priority(pkg) {
    return spawnSync('dpkg-query', ['-W', '-f', '${Priority} ${Essential}', pkg], {
      encoding: 'utf8',
    }).stdout.trim();
  },
};

/**
 * Every library the engine's executables load that the package does not carry must come from a package a minimal
 * system has or from the .deb's Depends. **This judges by the priorities of the machine it runs on** (CI: Ubuntu 24.04's
 * required, important, standard and Essential), which is Ubuntu's list, not Debian's; a library that is in no dpkg
 * package cannot be judged and is a failure of its own.
 */
export function linuxProblems(engine, debFile, tools = dpkgTools) {
  const problems = [];
  const depends = debFile ? tools.depends(debFile) : [];
  for (const [library, user] of tools.libraries(engine)) {
    if (user.endsWith('(not found)')) {
      problems.push(`${library}: ${user}`);
      continue;
    }
    const pkg = tools.owner(library);
    if (!pkg) {
      problems.push(
        `${path.basename(library)} is needed by ${user} and belongs to no dpkg package: it cannot be judged`,
      );
      continue;
    }
    const info = tools.priority(pkg);
    const minimal = /^(required|important|standard)\b/.test(info) || /yes$/.test(info);
    if (!minimal && !depends.includes(pkg))
      problems.push(
        `${path.basename(library)} (${pkg}, ${info}) is needed by ${user} and is not in the .deb's Depends`,
      );
  }
  return problems;
}

/**
 * Every file the .deb installs belongs to root and is written by root alone. Electron checks the asar's integrity on
 * macOS and Windows only, so on Linux this is what keeps another user's process from changing the app. A link's
 * own mode means nothing; a line that can't be read fails.
 */
export function ownerProblems(debFile, tools = dpkgTools) {
  const lines = tools.contents(debFile).split('\n').filter(Boolean);
  if (lines.length === 0) return ['the .deb lists no files'];
  const problems = [];
  for (const line of lines) {
    const found = /^([-dlh])([-rwxsStT]{9}) (\S+) +\d+ \S+ \S+ (.+)$/.exec(line);
    if (!found) {
      problems.push(`cannot be read: ${line}`);
      continue;
    }
    const [, type, mode, owner, file] = found;
    if (owner !== 'root/root' && owner !== '0/0') problems.push(`${file} belongs to ${owner}`);
    if (type !== 'l' && (mode[4] === 'w' || mode[7] === 'w'))
      problems.push(`${file} is writable by others than root (${mode})`);
  }
  return problems;
}

/** `<app>/Contents/Resources/engine` or `<app>/resources/engine`: the folder with dist/sidecar.mjs. */
export function findEngine(app) {
  for (const { full, entry } of walk(app))
    if (
      entry.isDirectory() &&
      entry.name === 'engine' &&
      fs.existsSync(path.join(full, 'dist', 'sidecar.mjs'))
    )
      return full;
  throw new Error(`no engine folder (dist/sidecar.mjs) under ${app}`);
}

export function audit({
  app,
  engine = findEngine(app),
  leaks = [],
  deb,
  hooks = MODULE_HOOKS,
  log = console.log,
  tools = dpkgTools,
  minElectronBytes,
}) {
  const failures = [];
  const check = (name, problems, note = '') => {
    log(`${problems.length ? 'FAIL' : 'PASS'}  ${name}${note ? `  (${note})` : ''}`);
    for (const p of problems.slice(0, 20)) log(`        ${p}`);
    if (problems.length) failures.push(name);
  };
  let files = 0;
  for (const { entry } of walk(app)) if (entry.isFile()) files += 1;
  check(
    'the engine is in the package',
    fs.existsSync(path.join(engine, 'dist', 'sidecar.mjs')) ? [] : [engine],
    `${files} files`,
  );
  check(
    'the natives, models and workers are real files beside the bundle',
    requiredFiles(hooks).filter((rel) => !fs.existsSync(path.join(engine, rel))),
  );
  for (const hook of hooks) hook.audit?.({ app, engine, platform: process.platform, check });
  check('no Python, torch, OpenCV, source map or development file', nameProblems(app));
  check('no secret, key or build-machine path in any file', secretProblems(app, leaks));
  check('no link points out of the package', linkProblems(app));
  check('Electron’s fuses are flipped in the built binary', fuseProblems(app, minElectronBytes));
  const longest = longestPath(app);
  check(
    'file paths fit the Windows limit under a long install path',
    longest.length > PATH_LIMIT - 120 ? [`${longest.file} is ${longest.length} characters`] : [],
    `longest ${longest.length}: ${longest.file}`,
  );
  if (process.platform === 'darwin')
    check('macOS: no forbidden entitlement, engine signatures verify', macProblems(app, engine));
  if (process.platform === 'darwin' && fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) {
    const info = infoOf(app);
    check('macOS: the app opens an exported library and nothing else', macTypeProblems(info));
    check('macOS: the app is who build/identity.json says', macIdentityProblems(info));
  }
  if (process.platform === 'linux')
    check(
      "Linux: the engine needs no library a minimal system lacks (judged by this machine's Ubuntu priorities)",
      linuxProblems(engine, deb, tools),
    );
  if (deb)
    check(
      'Linux: the .deb installs files that root alone owns and writes',
      ownerProblems(deb, tools),
    );
  if (deb)
    check('Linux: the app opens an exported library and nothing else', [
      ...desktopEntryProblems(tools.desktopEntry(deb)),
      ...mimeProblems(tools.mimeType(deb)),
    ]);
  if (deb)
    check(
      'Linux: the app is who build/identity.json says',
      debIdentityProblems(tools.packageName(deb), tools.desktopEntry(deb)),
    );
  return failures;
}

function flags(args, name) {
  const out = [];
  args.forEach((a, i) => a === `--${name}` && out.push(args[i + 1]));
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const app = path.resolve(args[0] ?? '');
  const engine = flags(args, 'engine')[0];
  const failures = audit({
    app,
    engine: engine ? path.resolve(engine) : undefined,
    leaks: flags(args, 'leak').filter(Boolean),
    deb: flags(args, 'deb')[0],
  });
  console.log(failures.length ? `\n${failures.length} audit check(s) failed` : '\naudit passed');
  process.exit(failures.length ? 1 : 0);
}
