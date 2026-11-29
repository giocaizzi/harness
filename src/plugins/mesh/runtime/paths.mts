// Where the mesh lives. One directory per user, shared by every harness on the machine.

import { homedir } from "node:os";
import { join } from "node:path";

export interface PathFacts {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
}

export const currentFacts = (): PathFacts => ({
  env: process.env,
  platform: process.platform,
  home: homedir(),
});

/**
 * `$HARNESS_MESH_DIR`, else `$XDG_STATE_HOME/harness/mesh` (default `~/.local/state/harness/mesh`); on Windows
 * `%LOCALAPPDATA%\harness\mesh`, which is per user and not roamed.
 */
export function meshDir({ env, platform, home }: PathFacts): string {
  const override = env.HARNESS_MESH_DIR;
  if (override !== undefined && override.length > 0) return override;
  if (platform === "win32") {
    const base = env.LOCALAPPDATA;
    return join(
      base !== undefined && base.length > 0
        ? base
        : join(home, "AppData", "Local"),
      "harness",
      "mesh",
    );
  }
  const state = env.XDG_STATE_HOME;
  return join(
    state !== undefined && state.length > 0
      ? state
      : join(home, ".local", "state"),
    "harness",
    "mesh",
  );
}
