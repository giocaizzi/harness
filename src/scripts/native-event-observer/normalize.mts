export type ObserverHarness = "claude" | "copilot";

export interface ObservationRecord {
  observationId: string;
  sequence: number;
  time: string;
  harness: ObserverHarness;
  event: string;
  notificationType?: string;
  notificationState?: string;
}

export const OBSERVER_EVENTS = {
  claude: [
    "SessionStart",
    "UserPromptSubmit",
    "Stop",
    "SessionEnd",
    "Notification",
    "PostToolUseFailure",
  ],
  copilot: [
    "sessionStart",
    "userPromptSubmitted",
    "agentStop",
    "sessionEnd",
    "notification",
    "errorOccurred",
  ],
} as const;

const NOTIFICATION_TYPES = new Set([
  "permission_prompt",
  "elicitation_dialog",
  "idle_prompt",
  "auth_success",
  "task_finished",
  "queued_command",
]);
const NOTIFICATION_STATES = new Set([
  "active",
  "closed",
  "dismissed",
  "ended",
  "open",
  "pending",
  "resolved",
  "started",
]);
const OBSERVATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface OptionalAllowedValue {
  valid: boolean;
  value?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isObserverHarness(value: string): value is ObserverHarness {
  return value === "claude" || value === "copilot";
}

function pickAllowedValue(
  payload: Record<string, unknown>,
  keys: string[],
  allowed: Set<string>,
): OptionalAllowedValue {
  const present = keys.filter((key) => Object.hasOwn(payload, key));
  if (present.length > 1) return { valid: false };
  const key = present[0];
  if (key === undefined) return { valid: true };
  const value = payload[key];
  if (typeof value !== "string" || !allowed.has(value)) {
    return { valid: false };
  }
  return { valid: true, value };
}

/**
 * Reduce one harness payload to the local observation allowlist.
 */
export function normalizeObservation(
  harness: string,
  event: string,
  payload: unknown,
  observationId: string,
  sequence: number,
  time: string,
): ObservationRecord | undefined {
  if (
    !isObserverHarness(harness) ||
    !OBSERVER_EVENTS[harness].some((allowedEvent) => allowedEvent === event) ||
    !isRecord(payload) ||
    !OBSERVATION_ID_PATTERN.test(observationId) ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time
  ) {
    return undefined;
  }

  const record: ObservationRecord = {
    observationId,
    sequence,
    time,
    harness,
    event,
  };
  if (event !== "Notification" && event !== "notification") {
    return record;
  }

  const notificationType = pickAllowedValue(
    payload,
    ["notification_type", "notificationType", "type"],
    NOTIFICATION_TYPES,
  );
  const notificationState = pickAllowedValue(
    payload,
    ["notification_state", "notificationState", "state"],
    NOTIFICATION_STATES,
  );
  if (!notificationType.valid || !notificationState.valid) {
    return undefined;
  }
  if (notificationType.value !== undefined) {
    record.notificationType = notificationType.value;
  }
  if (notificationState.value !== undefined) {
    record.notificationState = notificationState.value;
  }
  return record;
}
