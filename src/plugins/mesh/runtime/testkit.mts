// Test support: a mesh over a throwaway directory with a fake clock, fake processes and deterministic ids. No sleeps,
// no real process probing, no network.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProcessFacts } from "../core/liveness.mjs";
import { Mesh, type Registration } from "./mesh.mjs";
import type { Run } from "./process.mjs";
import { MeshStore } from "./store.mjs";

export interface Rig {
  dir: string;
  store: MeshStore;
  mesh: Mesh;
  clock: { now: number };
  /** Pids the fake probe reports alive, with their start times. */
  procs: Map<number, number | null>;
  run: Run;
  cleanup: () => void;
}

export const T0 = 1_700_000_000_000;

export function rig(cli = "mesh"): Rig {
  const dir = mkdtempSync(join(tmpdir(), "mesh-test-"));
  const clock = { now: T0 };
  const procs = new Map<number, number | null>();
  const opened = MeshStore.open(join(dir, "mesh"), { now: () => clock.now });
  if (!opened.ok) throw new Error(`store did not open: ${opened.reason}`);
  let counter = 0;
  const mesh = new Mesh({
    store: opened.value,
    probe: (pid): ProcessFacts => ({
      alive: procs.has(pid),
      startedAt: procs.get(pid) ?? null,
    }),
    cli,
    now: () => clock.now,
    newId: () => `msg-${String((counter += 1))}`,
    newSeq: () => (counter + 4096).toString(16),
  });
  return {
    dir,
    store: opened.value,
    mesh,
    clock,
    procs,
    run: () => null,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Register a session whose process is alive. */
export function enroll(r: Rig, over: Partial<Registration> & { id: string }) {
  const pid = over.pid ?? 1000 + r.procs.size;
  r.procs.set(pid, over.pidStartedAt ?? null);
  return r.mesh.register({
    harness: "claude",
    pid,
    pidStartedAt: null,
    cwd: "/work/app",
    repo: "/work/app",
    worktree: "/work/app",
    branch: "main",
    ...over,
  });
}
