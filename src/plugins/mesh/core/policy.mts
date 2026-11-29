// The mesh's resource limits as arithmetic over what is already on disk. No state of its own: the pending messages
// are the rate record, so a drained inbox forgets and nothing needs a clock file.

import type { Limits, MeshMessage } from "./types.mjs";

export type Admission =
  | { ok: true; drop: number }
  | { ok: false; reason: "too-long" | "rate-limited" | "empty" };

/** The characters of a message body, for the size cap. */
export const textOf = (message: Pick<MeshMessage, "parts">): string =>
  message.parts.map((part) => part.text).join("\n");

/**
 * Whether `from` may add a message of `text` to an inbox that holds `pending` (oldest first), and how many of the
 * oldest to drop to stay inside the inbox cap. A body is refused when empty or over the cap; a sender with
 * `maxPerSender` messages already pending inside the window is refused until the recipient drains.
 */
export function admit(
  limits: Limits,
  pending: readonly Pick<MeshMessage, "from" | "sentAt">[],
  from: string,
  text: string,
  now: number,
): Admission {
  if (text.trim().length === 0) return { ok: false, reason: "empty" };
  if (text.length > limits.maxTextChars) {
    return { ok: false, reason: "too-long" };
  }
  const recent = pending.filter(
    (message) =>
      message.from === from && now - message.sentAt < limits.rateWindowMs,
  ).length;
  if (recent >= limits.maxPerSender) {
    return { ok: false, reason: "rate-limited" };
  }
  return { ok: true, drop: Math.max(0, pending.length + 1 - limits.maxInbox) };
}

/** How many of the oldest `messages` one delivery takes, inside its message and character budgets (at least one). */
export function takeCount(
  limits: Limits,
  messages: readonly Pick<MeshMessage, "parts">[],
): number {
  let chars = 0;
  let count = 0;
  for (const message of messages) {
    chars += textOf(message).length;
    if (
      count > 0 &&
      (count >= limits.maxDeliverMessages || chars > limits.maxDeliverChars)
    ) {
      break;
    }
    count += 1;
  }
  return count;
}
