import type {
  GuardRules,
  UsageLevel,
  StringValue,
  ThrottleMode,
  SpawnEvaluationInput,
  SpawnDecision,
} from "../types.mjs";

export function usageLevel(
  percent: number | null | undefined,
  rules: GuardRules,
): UsageLevel {
  if (percent == null) return "unknown";
  if (percent >= rules.usage.throttlePercent) return "throttle";
  if (percent >= rules.usage.warnPercent) return "warn";
  return "ok";
}

// What the throttle does at its level, from GUARD_THROTTLE: `warn` (the spawn runs), `ask`, `deny` or `off`. Any
// other value, unset included, is the default in the rules.
export function throttleMode(
  value: StringValue,
  rules: GuardRules,
): ThrottleMode {
  const v = String(value ?? "")
    .trim()
    .toLowerCase();
  return v === "warn" || v === "ask" || v === "deny" || v === "off"
    ? v
    : rules.usage.throttleMode;
}

// Spawning a subagent: once usage is at the throttle level, the mode's action (warn, ask or deny), never before.
export function evaluateSpawn({
  usagePercent,
  resetsAt,
  rules,
  mode = rules.usage.throttleMode,
}: SpawnEvaluationInput): SpawnDecision {
  const level = usageLevel(usagePercent, rules);
  if (level !== "throttle" || mode === "off") return { action: "allow", level };
  // resetsAt: ISO string (Claude mods API) or epoch seconds (status line)
  const ms =
    typeof resetsAt === "number" ? resetsAt * 1000 : Date.parse(resetsAt ?? "");
  const when = Number.isFinite(ms)
    ? ` (resets ${new Date(ms).toLocaleString()})`
    : "";
  const usage = `Plan usage is at ${String(Math.round(usagePercent ?? NaN))}%${when}.`;
  if (mode !== "deny")
    return { action: mode === "ask" ? "ask" : "warn", level, reason: usage };
  return {
    action: "deny",
    level,
    reason: `${usage} Do the work in this session instead of spawning subagents, or wait for the reset.`,
  };
}
