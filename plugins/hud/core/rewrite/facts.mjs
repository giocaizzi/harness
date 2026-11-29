import { refKey } from "./work-items.mjs";
import { STATE_TTL_MS } from "./statuses.mjs";
export const MISS_TTL_MS = 30_000;
export function createFacts({ stat = async () => {
    await Promise.resolve();
    return null;
}, commit = async () => {
    await Promise.resolve();
    return false;
}, state = async () => {
    await Promise.resolve();
    return null;
}, now = Date.now, } = {}) {
    const known = new Map();
    const pending = new Map();
    const ask = (key, fn, ttl) => {
        const k = known.get(key);
        if (k && (!ttl || now() - k.at < (k.v === null ? ttl.miss : ttl.hit)))
            return k.v;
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
        return k?.v;
    };
    return {
        stat: (p) => ask(`stat:${p}`, () => stat(p)),
        commit: (sha) => ask(`commit:${sha}`, () => commit(sha)),
        state: (r, ref) => ask(`state:${refKey(r, ref)}`, () => state(r, ref), {
            hit: STATE_TTL_MS,
            miss: MISS_TTL_MS,
        }),
        get pending() {
            return pending.size;
        },
        async settle(ms = 2000) {
            if (!pending.size)
                return false;
            let timer;
            const all = Promise.all([...pending.values()]);
            await Promise.race([
                all,
                new Promise((resolve) => {
                    timer = setTimeout(resolve, ms);
                }),
            ]);
            if (timer)
                clearTimeout(timer);
            return true;
        },
    };
}
