import type {
  ForgeType,
  GitHubPrPayload,
  PrInfo,
  PrCheckStatus,
  GitLabMrPayload,
  AzurePrItem,
  AzurePrPolicy,
  RepoState,
} from "../types.mjs";

// The forge a remote URL belongs to: github, gitlab, azure, or null for any other.
export function forgeOf(url?: string | null): ForgeType | null {
  if (!url) return null;
  if (/github\.com[:/]/.test(url)) return "github";
  if (/dev\.azure\.com|visualstudio\.com/.test(url)) return "azure";
  if (url.includes("gitlab")) return "gitlab";
  return null;
}

// A pull request as every forge's reader returns it: number, url, state (open | merged | closed) and one entry per
// check (pass | fail | pending).
// GitHub: `gh pr view --json number,url,state,statusCheckRollup`.
export function githubPr(j?: GitHubPrPayload | null): PrInfo | null {
  if (!j) return null;
  const check = (c: {
    conclusion?: string;
    state?: string;
    status?: string;
  }): PrCheckStatus =>
    [
      "FAILURE",
      "ERROR",
      "TIMED_OUT",
      "CANCELLED",
      "STARTUP_FAILURE",
      "ACTION_REQUIRED",
    ].includes(c.conclusion ?? c.state ?? "")
      ? "fail"
      : (c.status ? c.status !== "COMPLETED" : c.state === "PENDING")
        ? "pending"
        : "pass";
  return {
    number: j.number,
    url: j.url ?? null,
    state: (j.state ?? "OPEN").toLowerCase(),
    checks: (j.statusCheckRollup ?? []).map(check),
  };
}

// GitLab: `glab mr view --output json` (the API's merge request): its head pipeline is its one check.
export function gitlabMr(j?: GitLabMrPayload | null): PrInfo | null {
  if (!j) return null;
  const p = (j.head_pipeline ?? j.pipeline)?.status;
  const check: PrCheckStatus[] = !p
    ? []
    : p === "success" || p === "skipped"
      ? ["pass"]
      : ["failed", "canceled"].includes(p)
        ? ["fail"]
        : ["pending"];
  return {
    number: j.iid,
    url: j.web_url ?? null,
    state:
      j.state === "opened"
        ? "open"
        : j.state === "merged"
          ? "merged"
          : "closed",
    checks: check,
  };
}

// Azure DevOps: `az repos pr list --source-branch <branch> --status all --top 1` and `az repos pr policy list --id <n>`:
// each policy evaluation is a check.
export function azurePr(
  list?: readonly AzurePrItem[] | null,
  policies?: readonly AzurePrPolicy[] | null,
): PrInfo | null {
  const j = list?.[0];
  if (j?.pullRequestId === undefined) return null;
  const check = (p: AzurePrPolicy): PrCheckStatus =>
    p.status === "rejected" || p.status === "broken"
      ? "fail"
      : p.status === "running" || p.status === "queued"
        ? "pending"
        : "pass";
  const state =
    j.status === "completed"
      ? "merged"
      : j.status === "abandoned"
        ? "closed"
        : "open";
  const url = j.repository?.webUrl
    ? `${j.repository.webUrl}/pullrequest/${String(j.pullRequestId)}`
    : null;
  return {
    number: j.pullRequestId,
    url,
    state,
    checks: (policies ?? []).map(check),
  };
}

// Roll up one forge's PR and git facts into the band's repo state.
export function repoState(
  pr?: PrInfo | null,
  counts?: string | null,
  shortstat?: string | null,
  porcelain?: string | null,
): RepoState {
  const [behind = 0, ahead = 0] = (counts ?? "")
    .trim()
    .split(/\s+/)
    .map(Number);
  const checks = pr?.checks ?? [];
  const ci: "pass" | "fail" | "pending" | null = checks.includes("fail")
    ? "fail"
    : checks.includes("pending")
      ? "pending"
      : checks.length
        ? "pass"
        : null;
  const n = (re: RegExp): number => Number(re.exec(shortstat ?? "")?.[1] ?? 0);
  const untracked = (porcelain ?? "")
    .split("\n")
    .filter((l) => l.startsWith("??")).length;
  return {
    pr: pr
      ? {
          number: pr.number,
          url: pr.url,
          state: pr.state,
          ci,
          passed: checks.filter((c) => c === "pass").length,
          total: checks.length,
        }
      : null,
    ahead: ahead || 0,
    behind: behind || 0,
    changes: {
      files: n(/(\d+) files? changed/),
      added: n(/(\d+) insertions?/),
      removed: n(/(\d+) deletions?/),
      untracked,
    },
  };
}
