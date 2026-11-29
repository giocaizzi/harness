// Joining the mesh: the one place a session's facts (its process, its working directory and git state) become a
// registry entry. Adapters give the host-specific parts (a stable key, the pid, the directory) and call this.

import { deriveSessionId } from "../core/ids.mjs";
import type { SessionEntry } from "../core/types.mjs";
import type { MeshHost } from "./create.mjs";
import { workFacts } from "./git.mjs";

export interface JoinInfo {
  harness: string;
  /** What is stable for this session: a harness session id, or the process for an in-process host. */
  key: string;
  pid: number;
  cwd: string;
}

/** Register (or refresh) the session in the mesh. */
export function joinMesh(
  { mesh, probe, run }: MeshHost,
  info: JoinInfo,
): SessionEntry {
  return mesh.register({
    id: deriveSessionId(info.harness, info.key),
    harness: info.harness,
    pid: info.pid,
    pidStartedAt: probe(info.pid).startedAt,
    ...workFacts(info.cwd, run),
  });
}
