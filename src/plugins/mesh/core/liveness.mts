// Whether a registry entry still belongs to a running session. The facts (is the pid alive, when did that process
// start) come from the caller; this file only decides.

export interface ProcessFacts {
  alive: boolean;
  /** Epoch ms the process at that pid started, or null when the platform cannot say. */
  startedAt: number | null;
}

/** `ps` reports start times to the second, and the entry's was read a moment apart from it. */
export const START_TOLERANCE_MS = 5000;

/**
 * Live when the pid answers and, where both start times are known, they agree: a pid recycled by another process
 * has a different start time, so its stale entry reads as dead.
 */
export function isLive(
  entry: { pidStartedAt: number | null },
  facts: ProcessFacts,
): boolean {
  if (!facts.alive) return false;
  if (entry.pidStartedAt === null || facts.startedAt === null) return true;
  return Math.abs(entry.pidStartedAt - facts.startedAt) <= START_TOLERANCE_MS;
}

/** The seconds in a `ps -o etime=` value (`[[dd-]hh:]mm:ss`), or null when it is not one. */
export function parseEtime(text: string): number | null {
  const match = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(text);
  if (match === null) return null;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86400 +
    Number(hours ?? 0) * 3600 +
    Number(minutes) * 60 +
    Number(seconds)
  );
}
