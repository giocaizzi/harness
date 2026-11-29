// Turning what a person or an agent typed (`send <id|name>`) into one live peer.

import type { SessionEntry } from "./types.mjs";

export type Resolution =
  | { kind: "found"; entry: SessionEntry }
  | { kind: "none"; query: string }
  | { kind: "ambiguous"; query: string; candidates: SessionEntry[] };

/** An exact id, else an exact name, else a unique id prefix; two matches at one step are ambiguous, never guessed. */
export function resolveTarget(
  entries: readonly SessionEntry[],
  query: string,
): Resolution {
  const q = query.trim().toLowerCase();
  const steps: ((entry: SessionEntry) => boolean)[] = [
    (entry) => entry.id === q,
    (entry) => entry.name.toLowerCase() === q,
    (entry) => q.length >= 3 && entry.id.startsWith(q),
  ];
  for (const step of steps) {
    const hits = entries.filter(step);
    const [only] = hits;
    if (hits.length === 1 && only !== undefined) {
      return { kind: "found", entry: only };
    }
    if (hits.length > 1) {
      return { kind: "ambiguous", query, candidates: hits };
    }
  }
  return { kind: "none", query };
}

export type SelfLookup =
  | { kind: "found"; entry: SessionEntry }
  | { kind: "unknown"; wanted: string }
  | { kind: "shared"; candidates: SessionEntry[] }
  | { kind: "outside" };

/**
 * The session a caller is: the one it names (`wanted`, an id or a name), else the one whose process is the nearest
 * ancestor of the caller. Two sessions in one process cannot be told apart, and a caller outside every session is
 * said so; neither is guessed.
 */
export function findSession(
  entries: readonly SessionEntry[],
  caller: { ancestors: readonly number[]; wanted?: string | undefined },
): SelfLookup {
  const { wanted } = caller;
  if (wanted !== undefined && wanted.length > 0) {
    const entry = entries.find((e) => e.id === wanted || e.name === wanted);
    return entry === undefined
      ? { kind: "unknown", wanted }
      : { kind: "found", entry };
  }
  for (const pid of caller.ancestors) {
    const here = entries.filter((e) => e.pid === pid);
    const [only] = here;
    if (only !== undefined && here.length === 1) {
      return { kind: "found", entry: only };
    }
    if (here.length > 1) return { kind: "shared", candidates: here };
  }
  return { kind: "outside" };
}
