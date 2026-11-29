// Session and message identity. Ids become file names, so they are short, lower case and derived, never typed in.

import { createHash } from "node:crypto";

/** A session id derived from the harness and a key that is stable for the session (its id, or its process). */
export function deriveSessionId(harness: string, key: string): string {
  const slug = harness.toLowerCase().replace(/[^a-z0-9]/g, "") || "session";
  const digest = createHash("sha256")
    .update(`${harness}\0${key}`)
    .digest("hex")
    .slice(0, 8);
  return `${slug}-${digest}`;
}

const pad = (value: number, width: number): string =>
  String(Math.max(0, Math.trunc(value))).padStart(width, "0");

/**
 * The inbox file name: `<ts>-<seq>-<from>.json`. The zero-padded timestamp makes a name sort replay order, `seq` (a
 * random hex string) keeps two messages of one millisecond apart.
 */
export const messageFileName = (
  sentAt: number,
  seq: string,
  from: string,
): string => `${pad(sentAt, 13)}-${seq}-${from}.json`;

const MESSAGE_FILE = /^\d{13}-[0-9a-f]{4,16}-[a-z0-9._-]+\.json$/;

/** Whether `name` is a message file (not a temp file of a write in progress, not a stray). */
export const isMessageFile = (name: string): boolean => MESSAGE_FILE.test(name);

/** The default display name: the harness and the directory the session works in. */
export function defaultName(
  harness: string,
  repo: string | null,
  cwd: string,
): string {
  const base = (repo ?? cwd).split(/[\\/]/).filter(Boolean).pop() ?? "";
  const clean = base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  return (clean.length > 0 ? `${harness}-${clean}` : harness).slice(0, 48);
}

/** The sender and send time a message file's name carries, so a rate check reads no file; null for a stray name. */
export function parseMessageName(
  name: string,
): { sentAt: number; from: string } | null {
  if (!isMessageFile(name)) return null;
  const match = /^(\d{13})-[0-9a-f]+-(.+)\.json$/.exec(name);
  const [, ts, from] = match ?? [];
  return ts === undefined || from === undefined
    ? null
    : { sentAt: Number(ts), from };
}
