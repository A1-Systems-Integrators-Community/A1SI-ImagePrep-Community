// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What each smoke job file shares: one job's JSON line, the flags and the exit status.
const args = process.argv.slice(2);
export const flag = (name) => args[args.indexOf(`--${name}`) + 1];

const results = [];
export async function job(name, body) {
  const started = Date.now();
  try {
    const detail = await body();
    results.push({ name, ok: true, ms: Date.now() - started, detail });
  } catch (error) {
    results.push({
      name,
      ok: false,
      ms: Date.now() - started,
      detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    });
  }
  console.log(JSON.stringify(results.at(-1)));
}

export const need = (condition, message) => {
  if (!condition) throw new Error(message);
};

export const finish = () => process.exit(results.some((r) => !r.ok) ? 1 : 0);
