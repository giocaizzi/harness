import { refKey } from "./work-items.mjs";
import { STATE_TTL_MS } from "./statuses.mjs";
import type { ForgeRepoInfo, WorkItemReference, Facts } from "../types.mjs";

export const MISS_TTL_MS = 30_000;

export function createFacts({
  stat = async () => {
    await Promise.resolve();
    return null;
  },
  commit = async () => {
    await Promise.resolve();
    return false;
  },
  state = async () => {
    await Promise.resolve();
    return null;
  },
  now = Date.now,
}: {
  stat?: (p: string) => Promise<string | null>;
  commit?: (sha: string) => Promise<boolean>;
  state?: (
    r: ForgeRepoInfo,
    ref: WorkItemReference,
  ) => Promise<{ kind: string; state: string } | null>;
  now?: () => number;
} = {}): Facts {
  const known = new Map<string, { v: unknown; at: number }>();
  const pending = new Map<string, Promise<unknown>>();
  const ask = <T,>(
    key: string,
    fn: () => Promise<T>,
    ttl?: { hit: number; miss: number },
  ): T | null | undefined => {
    const k = known.get(key);
    if (k && (!ttl || now() - k.at < (k.v === null ? ttl.miss : ttl.hit)))
      return k.v as T;
    if (!pending.has(key)) {
      const p = Promise.resolve()
        .then(fn)
        .catch(() => null)
        .then((v) => {
          known.set(key, { v: v ?? null, at: now() });
          pending.delete(key);
          return v;
        });
      pending.set(key, p);
    }
    return k?.v as T | undefined;
  };
  return {
    stat: (p: string) => ask(`stat:${p}`, () => stat(p)),
    commit: (sha: string) => ask(`commit:${sha}`, () => commit(sha)),
    state: (r: ForgeRepoInfo, ref: WorkItemReference) =>
      ask(`state:${refKey(r, ref)}`, () => state(r, ref), {
        hit: STATE_TTL_MS,
        miss: MISS_TTL_MS,
      }),
    get pending() {
      return pending.size;
    },
    async settle(ms = 2000): Promise<boolean> {
      if (!pending.size) return false;
      let timer: NodeJS.Timeout | undefined;
      const all = Promise.all([...pending.values()]);
      await Promise.race([
        all,
        new Promise((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      ]);
      if (timer) clearTimeout(timer);
      return true;
    },
  };
}
