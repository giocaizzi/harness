// Assembles the live mesh for one process: the store at the per-user directory, the process probe, and the command a
// reply is sent with. Adapters and the CLI call this once; tests build `Mesh` from fakes instead.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Mesh } from "./mesh.mjs";
import { currentFacts, meshDir, type PathFacts } from "./paths.mjs";
import { makeProbe, run, type Probe, type Run } from "./process.mjs";
import { MeshStore, type StoreResult } from "./store.mjs";

/** The plugin's root directory (this file is `<root>/runtime/create.mjs` once emitted). */
export const pluginRoot = (): string =>
  join(dirname(fileURLToPath(import.meta.url)), "..");

/** The command an agent runs to send a reply. */
export const cliCommand = (root: string = pluginRoot()): string =>
  `node ${JSON.stringify(join(root, "skills", "mesh", "scripts", "mesh.mjs"))}`;

export interface MeshHost {
  mesh: Mesh;
  store: MeshStore;
  run: Run;
  probe: Probe;
}

export interface OpenOptions {
  facts?: PathFacts;
  run?: Run;
  cli?: string;
}

/** Open the mesh directory (refused when it is not ours) and the use-cases over it. */
export function openMesh(options: OpenOptions = {}): StoreResult<MeshHost> {
  const runner = options.run ?? run;
  const store = MeshStore.open(meshDir(options.facts ?? currentFacts()));
  if (!store.ok) return store;
  const probe = makeProbe(runner);
  return {
    ok: true,
    value: {
      mesh: new Mesh({
        store: store.value,
        probe,
        cli: options.cli ?? cliCommand(),
      }),
      store: store.value,
      run: runner,
      probe,
    },
  };
}
