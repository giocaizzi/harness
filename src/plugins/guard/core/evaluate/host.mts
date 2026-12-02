import { hit, riskyMatch } from "../features/risky.mjs";
import { matchable } from "../command/analysis.mjs";
import type {
  HostFacts,
  GuardRules,
  SessionState,
  CommandDecision,
} from "../types.mjs";

// A bare heavy command is denied once a session, strained host or not, with the wrapper command to run instead: the
// wrapper waits for a slot and for load, so parallel agents do not pile builds and test suites onto one host (#437).
export function evaluateHostStrain(
  command: string,
  host: HostFacts,
  rules: GuardRules,
  state: SessionState,
): CommandDecision | null {
  if (!hostJudged(command, rules, state.reminded)) return null;
  state.reminded.add("host");
  const { loadCap, cpuPercentCap, freeFloorGb } = rules.host;
  const strained =
    (host.load1 ?? 0) > loadCap ||
    (host.cpuPercent ?? 0) > cpuPercentCap ||
    (host.freeGb ?? Infinity) < freeFloorGb;
  const why = strained
    ? `The host is strained (${host.load1 != null ? `load ${String(host.load1)}` : `cpu ${String(host.cpuPercent)}%`}, ${String(host.freeGb)} GB free; caps ${host.load1 != null ? String(loadCap) : `${String(cpuPercentCap)}%`} / ${String(freeFloorGb)} GB). `
    : "Heavy commands (builds, test suites, emulators) run through the host's slot wrapper, so parallel agents do not overload one host; this reminder comes once a session. ";
  const script = host.heavyScript;
  const how = script
    ? `Run it as \`${heavyCommand(script, command)}\` (wrap the heavy step itself when the command chains several), ` +
      "or through the repo's own heavy wrapper if it ships one: it waits for a slot and for load instead of failing."
    : "Load the `host-hygiene` skill and run the command through its scripts/heavy.sh (scripts/heavy.ps1 on Windows; " +
      "scripts/lease.sh or lease.ps1 for a simulator or emulator run), or the repo's own heavy wrapper if it ships one: " +
      "it waits for a slot and for load instead of failing.";
  return { action: "deny", rule: "host", reason: why + how };
}

// The command run through the wrapper at `script`: heavy.ps1 through PowerShell, heavy.sh directly.
export const heavyCommand = (script: string, command: string): string =>
  script.endsWith(".ps1")
    ? `pwsh -NoProfile -File "${script}" ${command.trim()}`
    : `"${script}" ${command.trim()}`;

// Whether the host rule judges this command: a heavy command, not already run through the heavy wrapper (which waits
// for its slot and load on its own), and no host deny yet this session (`reminded`).
export function hostJudged(
  command: string,
  rules: GuardRules,
  reminded: Set<string>,
): boolean {
  return (
    hit(rules.heavy, command, { remote: false }) !== undefined &&
    !new RegExp(rules.host.wrapper).test(command) &&
    !reminded.has("host")
  );
}
// Adapters ask this before gathering host facts, so the (slow) uptime/df calls run only for heavy commands.
export function isHeavy(command: string, rules: GuardRules): boolean {
  return rules.heavy.some((r) =>
    new RegExp(r.match, "i").test(matchable(command, { remote: false })),
  );
}

export function isRisky(command: string, rules: GuardRules): boolean {
  return rules.risky.some((r) => riskyMatch(r, command));
}
