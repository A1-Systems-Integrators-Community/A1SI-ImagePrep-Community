// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * One signed-in client and one library per worker, and what has been imported so far in this run. The engine lives for
 * the whole run, so an imported image stays valid; the map is written to disk, because Playwright restarts its worker
 * after a failed test and the next test must not import the library again.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Api, waitFor, type ApiImage } from './api';
import { runDir } from './env';
import type { LibItem, Library } from './library';
import { openLibrary, proofModule } from './module';

export interface Imported {
  /** The API's image, after thumbnails and the score were done. */
  image?: ApiImage;
  /** The refusal's code, when the file was refused. */
  refused?: { code: string };
  importMs: number;
  settleMs: number;
  /** False when a background task (thumbnails, the score) never finished: a finding, recorded by the scenario. */
  complete?: boolean;
}

interface State {
  images: Record<string, Imported>;
}

export class Session {
  readonly api = new Api();
  readonly lib: Library = openLibrary();
  private state: State;
  private stateFile = path.join(runDir(), 'state.json');
  private copies = 0;

  constructor() {
    this.state = fs.existsSync(this.stateFile) ? (JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as State) : { images: {} };
  }

  async start(): Promise<this> {
    await this.api.signIn();
    await proofModule.checkEngine?.(this.api);
    return this;
  }

  private save(): void {
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state));
  }

  importedOf(id: string): Imported | undefined {
    return this.state.images[id];
  }

  /**
   * Imports each item once per run (a few at a time), then waits for their thumbnails and scores together. A refused
   * file is recorded with its code. `force` imports it again, into a folder of its own (for the duplicate proof).
   */
  async ensureImported(items: LibItem[], { concurrency = 4, force = false }: { concurrency?: number; force?: boolean } = {}): Promise<Map<string, Imported>> {
    // A forced import (the duplicate proofs) is kept apart under its own key: the file's normal entry must still name the
    // image the other scenarios use, which a proof may well delete afterwards.
    const slots = items
      .filter((i) => force || !this.state.images[i.id])
      .map((item) => ({ item, key: force ? `${item.id}#copy${(this.copies += 1)}` : item.id }));
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const slot = slots[next++];
        if (!slot) return;
        const started = Date.now();
        const { image, code } = await this.api.importFile(slot.item.file, { apart: force });
        const importMs = Date.now() - started;
        this.state.images[slot.key] = image ? { image, importMs, settleMs: 0 } : { refused: { code }, importMs, settleMs: 0 };
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, slots.length) }, worker));
    // Thumbnails and the score run in the background: wait for every accepted file together.
    const pending = slots.filter((s) => this.state.images[s.key]?.image);
    const settledStart = Date.now();
    await Promise.all(
      pending.map(async ({ item, key }) => {
        const entry = this.state.images[key]!;
        // The scoring queue has one slot and a big batch of imports waits in it: the allowance grows with what is queued.
        const scored = !proofModule.looksAt?.('score', item);
        const settled = await this.api.settled(entry.image!.id, { timeoutMs: 240_000 + 8_000 * pending.length, soft: true, scored });
        entry.image = settled;
        entry.complete = settled.width !== null && (!scored || settled.ai_detection_score !== null);
        entry.settleMs = Date.now() - settledStart;
      }),
    );
    this.save();
    const forced = new Map(slots.map((s) => [s.item.id, s.key]));
    return new Map(items.map((i) => [i.id, this.state.images[force ? forced.get(i.id)! : i.id]!]));
  }

  async importedImage(item: LibItem): Promise<ApiImage> {
    const got = (await this.ensureImported([item])).get(item.id)!;
    if (!got.image) throw new Error(`${item.id} was refused: ${got.refused?.code}`);
    return got.image;
  }

  async waitUntil<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000): Promise<T> {
    return waitFor(what, fn, { timeoutMs });
  }
}

let session: Promise<Session> | null = null;

/** The worker's session: signs in on first use. */
export function getSession(): Promise<Session> {
  session ??= new Session().start();
  return session;
}
