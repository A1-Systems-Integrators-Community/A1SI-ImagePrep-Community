// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The repository's own conformance data, checked on every `make engine-check`: the stored traces and goldens are sound
// and match their scenarios; every trace the stub serves replays green against it.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bootServer,
  checkData,
  dataSize,
  goldenSource,
  listScenarios,
  listTraces,
  loadAccepted,
  loadManifest,
  loadScenario,
  loadTrace,
  replayTrace,
  SIZE_BUDGET_BYTES,
  traceToSpec,
  formatReport,
} from '@imageprep/testkit';

const root = path.resolve(import.meta.dirname, '..');
describe('traces and goldens', () => {
  it('are sound: hashes, files, accepted.json, the size budget', () => {
    expect(checkData(root)).toEqual([]);
    const size = dataSize(root);
    expect(size.total).toBeLessThan(SIZE_BUDGET_BYTES);
  });

  it('has a trace for every scenario and a scenario for every trace', () => {
    expect(listTraces(root)).toEqual(listScenarios(root));
    expect(listTraces(root).length).toBeGreaterThanOrEqual(10);
  });

  it('keeps each trace in step with its scenario: edit a scenario, record it again', () => {
    for (const name of listScenarios(root)) {
      const trace = loadTrace(root, name);
      const scenario = loadScenario(root, name);
      expect(traceToSpec(trace), `${name}: the scenario changed after it was recorded`).toEqual({
        ...scenario,
        version: 1,
      });
    }
  });

  it('has every golden used by a trace, and every golden in the manifest used', () => {
    const used = listTraces(root).flatMap((n) =>
      loadTrace(root, n).steps.flatMap((s) =>
        s.response.body.kind === 'golden' ? [s.response.body.id] : [],
      ),
    );
    expect(used.sort()).toEqual(
      loadManifest(root)
        .goldens.map((g) => g.id)
        .sort(),
    );
  });

  it('lists an accepted.json entry for every loosened tolerance', () => {
    const accepted = new Set(loadAccepted(root).accepted.map((a) => a.id));
    for (const g of loadManifest(root).goldens)
      if (g.tolerance) expect(accepted.has(g.accepted ?? '')).toBe(true);
  });
});

describe('the stub engine', () => {
  const stubTraces = listTraces(root).filter((n) => loadTrace(root, n).stub);

  it('serves at least the proof trace', () => {
    expect(stubTraces).toContain('proof');
  });

  for (const name of stubTraces) {
    it(`replays ${name} green`, async () => {
      const trace = loadTrace(root, name);
      const server = await bootServer({ start: trace.start });
      try {
        const report = await replayTrace(
          trace,
          {
            client: server.client(),
            root,
            origins: [server.baseUrl, `http://localhost:${server.port}`],
          },
          goldenSource(root),
        );
        expect(report.steps.length).toBe(trace.steps.length);
        expect(formatReport(report)).toMatch(/PASS/);
      } finally {
        await server.close();
      }
    });
  }
});
