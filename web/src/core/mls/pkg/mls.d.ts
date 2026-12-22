/* tslint:disable */
/* eslint-disable */

/**
 * Result of [`Group::join_external`].
 */
export class ExternalJoin {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    take_group(): Group;
    get commit(): Uint8Array;
    set commit(value: Uint8Array | number[]);
    get groupInfo(): Uint8Array;
    set groupInfo(value: Uint8Array | number[]);
}

/**
 * One MLS group together with its private key material.
 */
export class Group {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Applies the commit returned by the last `receive`.
     */
    accept(): void;
    /**
     * False once this device has been removed.
     */
    active(): boolean;
    apply_commit(): void;
    /**
     * Prepares a commit. Once the server has put exactly these bytes into the group log, and
     * everything before them has been received, call `apply_commit`.
     */
    commit(identity: Identity, changes: any): any;
    static create(identity: Identity, id: Uint8Array | number[], meta: Uint8Array | number[]): Group;
    /**
     * Drops a commit the server refused.
     */
    discard_commit(): void;
    encrypt(identity: Identity, body: Uint8Array | number[]): Uint8Array;
    epoch(): number;
    /**
     * Derives a key that is known to exactly the current members and changes with every commit.
     */
    export_secret(label: string, length: number): Uint8Array;
    has_pending_commit(): boolean;
    /**
     * Whether members have asked to leave and a commit is needed before anything can be sent.
     */
    has_proposals(): boolean;
    id(): Uint8Array;
    /**
     * Leaf index of the member whose welcome we joined with. Not preserved by `save`.
     */
    invited_by(): number | undefined;
    /**
     * Joins with a welcome. `key_package` is the private part of the key package it refers to.
     */
    static join(key_package: Uint8Array | number[], welcome: Uint8Array | number[]): Group;
    /**
     * Joins without help from other members, using the group info. The caller must publish the
     * returned commit; until the server accepts it, the group must not be stored.
     */
    static join_external(identity: Identity, group_info: Uint8Array | number[]): ExternalJoin;
    static load(id: Uint8Array | number[], saved: Uint8Array | number[]): Group;
    members(): any;
    meta(): Uint8Array | undefined;
    own_index(): number;
    /**
     * Asks the remaining members to remove the device at `index`.
     */
    propose_removal(identity: Identity, index: number): Uint8Array;
    /**
     * Processes one entry of the group log. Commits by others are only staged.
     */
    receive(body: Uint8Array | number[]): any;
    save(): Uint8Array;
}

/**
 * The device's signature key pair and its credential.
 */
export class Identity {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Creates single-use key packages, or one reusable fallback if `last_resort` is set.
     */
    key_packages(count: number, last_resort: boolean): any;
    constructor(credential: Uint8Array | number[], public_key: Uint8Array | number[], private_key: Uint8Array | number[]);
}

/**
 * Argon2id with 64 MiB and 3 passes, for the app lock.
 */
export function argon2id(passphrase: Uint8Array | number[], salt: Uint8Array | number[]): Uint8Array;

/**
 * Validates a key package and returns the device it claims to belong to.
 */
export function inspect_key_package(bytes: Uint8Array | number[]): any;

/**
 * References of the key packages a welcome was encrypted to.
 */
export function welcome_references(welcome: Uint8Array | number[]): any;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_externaljoin_free: (a: number, b: number) => void;
    readonly __wbg_get_externaljoin_commit: (a: number) => [number, number];
    readonly __wbg_get_externaljoin_groupInfo: (a: number) => [number, number];
    readonly __wbg_group_free: (a: number, b: number) => void;
    readonly __wbg_identity_free: (a: number, b: number) => void;
    readonly __wbg_set_externaljoin_commit: (a: number, b: number, c: number) => void;
    readonly __wbg_set_externaljoin_groupInfo: (a: number, b: number, c: number) => void;
    readonly argon2id: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly externaljoin_take_group: (a: number) => [number, number, number];
    readonly group_accept: (a: number) => [number, number];
    readonly group_active: (a: number) => number;
    readonly group_apply_commit: (a: number) => [number, number];
    readonly group_commit: (a: number, b: number, c: any) => [number, number, number];
    readonly group_create: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly group_discard_commit: (a: number) => [number, number];
    readonly group_encrypt: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly group_epoch: (a: number) => number;
    readonly group_export_secret: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly group_has_pending_commit: (a: number) => number;
    readonly group_has_proposals: (a: number) => number;
    readonly group_id: (a: number) => [number, number];
    readonly group_invited_by: (a: number) => number;
    readonly group_join: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly group_join_external: (a: number, b: number, c: number) => [number, number, number];
    readonly group_load: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly group_members: (a: number) => [number, number, number];
    readonly group_meta: (a: number) => [number, number];
    readonly group_own_index: (a: number) => number;
    readonly group_propose_removal: (a: number, b: number, c: number) => [number, number, number, number];
    readonly group_receive: (a: number, b: number, c: number) => [number, number, number];
    readonly group_save: (a: number) => [number, number];
    readonly identity_key_packages: (a: number, b: number, c: number) => [number, number, number];
    readonly identity_new: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly inspect_key_package: (a: number, b: number) => [number, number, number];
    readonly welcome_references: (a: number, b: number) => [number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
