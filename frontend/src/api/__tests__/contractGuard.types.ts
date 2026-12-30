// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The frontend contract guard. Types only: `tsc` fails here when the API client's types
 * stop agreeing with the engine's frozen contract (`engine/packages/contract`, through
 * `../contract.generated.ts`). Nothing runs, and nothing imports this file.
 *
 * - A response the screens read (`Resp`): what the contract says the server sends must fit the type
 *   the client declares, so a field the screens read has to exist, with a type they can read.
 * - A request body the client sends (`Body`): what the client sends must fit the contract's request.
 *
 * The guard covers only the endpoint functions named below (`typeof api.<name>`); every other
 * function of `endpoints.ts` and `local.ts` is in `UNTYPED` with the reason, and
 * `contractGuard.test.ts` fails when a function is in neither. The recorded traces (L2) cover what
 * the OpenAPI schema can't say.
 */
import type * as api from '../endpoints';
import type {
  ContractErrorCode,
  ContractOperation,
  ContractOperations,
} from '../contract.generated';

export const NO_BODY = 'the contract has no response body (204)';
export const NOT_TYPED = 'the contract types neither the request nor the response';
const WRONG_SHAPE = 'the contract types it as another schema than the route sends (a schema guess)';
const INLINE_BODY = 'the body is built inline from ids or one string, nothing to compare';

/** Endpoint functions the guard does not check, each with why. A new function goes here or in a check. */
export const UNTYPED: Readonly<Record<string, string>> = {
  getLocalStatus: NOT_TYPED,
  setupAccount: NOT_TYPED,
  unlockAccount: NOT_TYPED,
  recoverAccount: NOT_TYPED,
  lockAccount: NOT_TYPED,
  reportActivity: NOT_TYPED,
  changePassword: NOT_TYPED,
  newRecoveryCode: NOT_TYPED,
  getLocalSettings: NOT_TYPED,
  saveLocalSettings: NOT_TYPED,
  getMe: NOT_TYPED,
  listPlatformPresets: NOT_TYPED,
  deleteImage: NO_BODY,
  deleteFolder: NO_BODY,
  deleteBatch: NO_BODY,
  deletePreset: NO_BODY,
  getImageBatches: NOT_TYPED,
  listImageOutputs: NOT_TYPED,
  getProcessingHistory: NOT_TYPED,
  scoreImage: NOT_TYPED,
  bulkMoveImages: NOT_TYPED,
  bulkDelete: WRONG_SHAPE,
  restoreImages: NOT_TYPED,
  bulkCopyFolders: WRONG_SHAPE,
  duplicateFolder: WRONG_SHAPE,
  bulkDeleteJobs: WRONG_SHAPE,
  cancelJob: WRONG_SHAPE,
  deleteJob: NO_BODY,
  getUpscaleEstimate: WRONG_SHAPE,
  duplicateBatch: 'the contract requires `name`; the app sends none to take the default',
  listBatchImages: WRONG_SHAPE,
  listBatchRuns: WRONG_SHAPE,
  addImagesToBatch: WRONG_SHAPE,
  removeImagesFromBatch: WRONG_SHAPE,
  renameJob: INLINE_BODY,
};

export type Check<T extends true> = T;

/** A response body of an operation of `Ops`: the union over its 2xx statuses. */
export type RespOf<Ops extends Record<K, { responses: object }>, K extends keyof Ops> = NonNullable<
  Ops[K]['responses'][Extract<keyof Ops[K]['responses'], `2${string}`>]
>;
type Resp<K extends ContractOperation> = RespOf<ContractOperations, K>;
type Req<K extends ContractOperation> = NonNullable<ContractOperations[K]['request']>;

export type Data<F extends (...args: never[]) => Promise<{ data: unknown }>> = Awaited<
  ReturnType<F>
>['data'];
type Body<F extends (...args: never[]) => unknown, I extends number> = Parameters<F>[I];

/**
 * The schema lists a field as required only when it is read-only, though a response always
 * carries every field, so a field being optional in the schema is not drift.
 */
type Full<T> = { [P in keyof T]-?: Deep<T[P]> };
type Deep<T> = T extends readonly (infer E)[] ? Deep<E>[] : T extends object ? Full<T> : T;
/**
 * What the schema leaves open: no type at all (`unknown`: a JSON field the schema doesn't
 * describe) or an object with no declared keys. The client may narrow those to what it reads.
 */
type Open<T> = unknown extends T
  ? true
  : T extends readonly (infer E)[]
    ? Open<E>
    : string extends keyof T
      ? true
      : false;
type RequiredKeys<T> = { [P in keyof T]-?: object extends Pick<T, P> ? never : P }[keyof T];

/**
 * The keys of `Client` the server can't satisfy: absent from `Server`, or of a type a reader of
 * `Client` can't take. `never` when the server's value fits.
 */
type ReadDrift<Server, Client> = {
  [P in keyof Client]-?: P extends keyof Server
    ? [Full<Server>[P]] extends [Client[P]]
      ? never
      : Open<Full<Server>[P]> extends true
        ? never
        : P
    : P extends RequiredKeys<Client>
      ? P
      : never;
}[keyof Client];

/** The keys the contract's request requires that the sent type leaves optional or out. */
type MissingRequired<Sent, Contract> = Exclude<RequiredKeys<Contract>, RequiredKeys<Sent>>;

/** The keys of `Sent` the contract's request doesn't take (or takes as another type). */
type WriteDrift<Sent, Contract> = {
  [P in keyof Sent]-?: P extends keyof Contract ? ([Sent[P]] extends [Contract[P]] ? never : P) : P;
}[keyof Sent];

/**
 * `Skip` lists the known findings of one check: a key stays out of the check only while its finding stands, and a key that no longer
 * drifts is an error, so a fixed finding has to leave the list.
 */
export type Fits<S, C, Skip extends string = never> = Verdict<ReadDrift<S, C>, Skip>;
export type Sends<S, C, Skip extends string = never> = Verdict<
  WriteDrift<S, C> | MissingRequired<S, C>,
  Skip
>;
type Verdict<Drift, Skip extends string> = [Exclude<Drift, Skip>] extends [never]
  ? [Exclude<Skip, Drift>] extends [never]
    ? true
    : `finding fixed, remove from Skip: ${Exclude<Skip, Drift> & string}`
  : `drift: ${Exclude<Drift, Skip> & string}`;

// ── Error codes ─────────────────────────────────────────────────────────────────────────────────
// Every code the app branches on exists in the error table.
export type _Codes = Check<

    | 'launch_refused'
    | 'session_expired'
    | 'file_too_large'
    | 'output_too_large'
    | 'not_found'
    | 'account_exists'
    | 'no_account'
    | 'password_required'
    | 'weak_password'
    | 'wrong_password'
    | 'wrong_recovery_code'
    | 'too_many_attempts'
    | 'unsupported_type' extends ContractErrorCode
    ? true
    : false
>;

// ── Known findings (the engine's contract is frozen, and these need a decision) ────────
/** The summary types `output_format` as a bare string; the app reads it as `OutputFormat`. */
type FindingOutputFormat = 'output_format';
/** A job takes `deconvolution_method` as `wiener` or `rl`; a preset returns it as free text, and the app holds one string. */
type FindingDeconvolution = 'deconvolution_method';

// ── Responses ───────────────────────────────────────────────────────────────────────────────────
export type _Folders = Check<
  Fits<Resp<'GET /folders/'>[number], Data<typeof api.listFolders>[number]>
>;
export type _Folder = Check<Fits<Resp<'GET /folders/{id}/'>, Data<typeof api.getFolder>>>;
export type _Batches = Check<
  Fits<Resp<'GET /batches/'>['results'][number], Data<typeof api.listBatches>['results'][number]>
>;
export type _GetBatch = Check<Fits<Resp<'GET /batches/{id}/'>, Data<typeof api.getBatch>>>;
export type _Batch = Check<Fits<Resp<'POST /batches/'>, Data<typeof api.createBatch>>>;
export type _Images = Check<
  Fits<Resp<'GET /images/'>['results'][number], Data<typeof api.listImages>['results'][number]>
>;
export type _Image = Check<Fits<Resp<'GET /images/{id}/'>, Data<typeof api.getImage>>>;
export type _Jobs = Check<
  Fits<Resp<'GET /jobs/'>['results'][number], Data<typeof api.listJobs>['results'][number]>
>;
export type _Job = Check<Fits<Resp<'GET /jobs/{id}/'>, Data<typeof api.getJob>>>;
export type _Presets = Check<
  Fits<Resp<'GET /presets/'>[number], Data<typeof api.listPresets>[number], FindingOutputFormat>
>;
export type _Preset = Check<Fits<Resp<'GET /presets/{id}/'>, Data<typeof api.getPreset>>>;
export type _Tags = Check<Fits<Resp<'GET /tags/'>[number], Data<typeof api.listTags>[number]>>;
export type _DeletedImages = Check<
  Fits<
    Resp<'GET /images/'>['results'][number],
    Data<typeof api.listDeletedImages>['results'][number]
  >
>;

// ── Request bodies ──────────────────────────────────────────────────────────────────────────────
export type _UpdateBatch = Check<
  Sends<Body<typeof api.updateBatch, 1>, Req<'PATCH /batches/{id}/'>>
>;
export type _CreateBatch = Check<Sends<Body<typeof api.createBatch, 0>, Req<'POST /batches/'>>>;
export type _CreateFolder = Check<Sends<Body<typeof api.createFolder, 0>, Req<'POST /folders/'>>>;
export type _UpdateFolder = Check<
  Sends<Body<typeof api.updateFolder, 1>, Req<'PATCH /folders/{id}/'>>
>;
export type _UpdateImage = Check<
  Sends<Body<typeof api.updateImage, 1>, Req<'PATCH /images/{id}/'>>
>;
export type _CreateTag = Check<Sends<Body<typeof api.createTag, 0>, Req<'POST /tags/'>>>;
export type _CreatePreset = Check<Sends<Body<typeof api.createPreset, 0>, Req<'POST /presets/'>>>;
export type _CreateJob = Check<
  Sends<Body<typeof api.createJob, 0>, Req<'POST /jobs/'>, FindingDeconvolution>
>;
