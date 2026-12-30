// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/procs: worker child processes: spawn with Node's permission flags, the
// JSON-lines protocol, the self-watchdog, the host kill of the whole tree, per-kind profiles, private folders,
// pre-admission, the parse worker. What Node's permission model does not give is in `profiles.ts`.
export { awake, awakeClock, type AwakeClock, type AwakeTimeout } from './awake.js';
export { serveWorker, type WorkerContext, type WorkerHandler } from './child.js';
export {
  killTree,
  ProcError,
  runOnce,
  spawnWorker,
  WorkerProcess,
  type ExitInfo,
  type ProcFailure,
  type WorkerOptions,
} from './host.js';
export { MAX_LINE_BYTES } from './protocol.js';
export { PROFILES, permissionArgs, realPath, type Profile, type ProfileName } from './profiles.js';
export {
  makeSafeWorkDir,
  makeWorkDir,
  removeWorkDir,
  resolveInside,
  stageInput,
  sweepWorkDirs,
  withWorkDir,
  type StageOptions,
} from './workdir.js';
export {
  admitDimensions,
  admitFileSize,
  admitMemory,
  DEFAULT_IMAGE_LIMITS,
  estimatePeakBytes,
  Refusal,
  type AdmissionCode,
  type ImageLimits,
} from './admit.js';
export {
  HeaderError,
  boxes,
  bufferSource,
  fdSource,
  MAX_READ,
  PROBE_BYTES,
  probeHeader,
  probeSource,
  type ByteSource,
  type HeaderInfo,
} from './probe.js';
export { CodedError, headerOps, parseHandler, withSource, type ParseOp } from './parse.js';
export {
  builtinWorkerEntry,
  createRunIn,
  probeFile,
  runWorker,
  type ProbeOptions,
  type RunInConfig,
  type RunWorkerOptions,
} from './runner.js';
export { checkLimit, checkOptionalLimit } from './limits.js';
