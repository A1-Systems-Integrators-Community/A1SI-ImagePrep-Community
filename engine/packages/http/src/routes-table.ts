// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The routes the app serves, kept so a path that exists under another method is a 405, not a 404, and so the
// trailing-slash redirect and the version check know what exists. Fastify answers 404 for both of those itself.
type Entry = { methods: Set<string>; pattern: RegExp };

export class RouteTable {
  private readonly entries = new Map<string, Entry>();

  add(method: string | readonly string[], url: string): void {
    const methods = Array.isArray(method) ? method : [method as string];
    const entry = this.entries.get(url) ?? { methods: new Set<string>(), pattern: toPattern(url) };
    for (const m of methods) entry.methods.add(m);
    this.entries.set(url, entry);
  }

  /** The methods served at `path` (a HEAD comes with each GET; OPTIONS always), empty when no route matches. */
  allowedMethods(path: string): string[] {
    const methods = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.pattern.test(path)) entry.methods.forEach((m) => methods.add(m));
    }
    if (methods.size === 0) return [];
    methods.delete('HEAD');
    if (methods.has('GET')) methods.add('HEAD');
    methods.add('OPTIONS');
    return [...methods].sort();
  }
}

function toPattern(url: string): RegExp {
  const source = url
    .split('/')
    .map((part) => (part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${source}$`);
}
