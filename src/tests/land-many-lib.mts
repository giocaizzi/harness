// Shared by tests/land-many.test.mjs and tests/land-many-2.test.mjs: the scripted `gh` on PATH and the runner of
// plugins/dev-tools/skills/land/scripts/land-many.mjs, which runs through node on every OS.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec, type ExecResult } from "./land-scripts-lib.mjs";

export { CONCURRENCY, win } from "./land-scripts-lib.mjs";

const script = fileURLToPath(
  new URL(
    "../plugins/dev-tools/skills/land/scripts/land-many.mjs",
    import.meta.url,
  ),
);

// The shim. SHIM_SCENARIO is { required: [ruleset names], classic: [protection names], prs: { <n>: [step...] },
// noAutoMerge?, expected?: { <n>: count } }; each GraphQL query for a PR takes its next step (the last one repeats).
// A step is 'error' or { state, merge, base, queue, queued, checks: {name: bucket}, runs: {workflow: suite status} };
// every head also carries a queued app suite with no workflow run, which never blocks. Each check is one CheckRun
// of workflow 'ci' and event 'pull_request' with an increasing databaseId; a step's \`runsOf: { <name>: [run...] }\`
// lists several runs of one check oldest-first, a run being a bucket ('pass', 'fail', 'pending', 'cancel',
// 'timed_out', 'skipped') or { bucket, workflow, event } to put it in another workflow or event. \`suites: [{ workflow,
// event, status, conclusion }]\` adds workflow-run suites in order (event defaults to 'pull_request', conclusion to null) next to \`runs\`. noAutoMerge refuses
// `gh pr merge --auto`; expected refuses that PR's first <count> enqueues and merges with gh's
// `Required status check ... is expected`. A step with `queued: 'after-enqueue'` reports true once that PR was
// enqueued. stacked: [n...] refuses those PRs' enqueues and merges as part of a stack; async: { <n>: [reply...] }
// answers that PR's merge-async request and then each poll of it (the last one repeats), a reply being 'pending',
// 'enqueued' (which counts as an enqueue), 'conflict' (HTTP 409: a request already pending, its uuid in the body), 'merged', 'failed' or 'failed-in-progress' (a failure naming a required
// check still in progress). stack: { <n>: { number, position, size } } puts those PRs in a native stack: their REST
// object (GET pulls/<n>) and the open-PR list carry it, the others have a null stack. mergeQueue: false drops the
// default branch's merge queue rule. stackAutoMerge: 'ok' | 'refused' (default) answers the includeStack
// enablePullRequestAutoMerge mutation, logged as `arm-stack <n> <head> includeStack=<true|false>`; refused exits 1 with
// the stacked-PR GraphQL error. protection: 'free-plan' | 'error' makes both branch-protection endpoints fail with
// the Free-plan 403 or a server error. garbleRules: <n> makes the default branch's rules endpoint print text that is not
// JSON once PR <n> is armed. A PR's GraphQL url is on ghes.example, so a listener proves it takes the PR's own url, never
// a github.com one built from the repo. An armed PR reads an autoMergeRequest (null on a step with
// `armDropped: true`); `disablePullRequestAutoMerge` is logged as `disarm <n>` and clears it (disarm: 'refused' fails it).
// events answers `gh event listen`: 'unsupported' prints a status line, then `unknown command`, and
// exits 1; 'hang' prints the status line and never exits (it ignores --timeout); a number makes the first listen call print one CloudEvent after that many ms and exit 0 (later calls
// behave as if absent); absent, a call waits its --timeout seconds and exits 8. Each listen call's pid goes to
// <scenario>.pids. Calls go to <scenario>.log.
const shim = `
import { readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const file = process.env.SHIM_SCENARIO
const sc = JSON.parse(readFileSync(file, 'utf8'))
const argv = process.argv.slice(2)
const log = (l) => appendFileSync(file + '.log', l + '\\n')
const field = (k) => { for (let i = 0; i < argv.length - 1; i++) if ((argv[i] === '-f' || argv[i] === '-F') && argv[i + 1].startsWith(k + '=')) return argv[i + 1].slice(k.length + 1) }
const jq = argv.indexOf('--jq')
// refuse(n): true (after logging it) while that PR still has \`is expected\` refusals left in the scenario.
const refuse = (n) => {
  const f = file + '.refused-' + n
  const done = existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0
  if (done >= (sc.expected?.[n] ?? 0)) return false
  writeFileSync(f, String(done + 1))
  log('refused ' + n)
  process.stderr.write('GraphQL: Required status check "check" is expected. (mergePullRequest)\\n')
  return true
}
// stack(n): true (after logging it) when that PR is in a stack, which gh refuses to merge or enqueue.
const stack = (n) => {
  if (!(sc.stacked ?? []).includes(Number(n))) return false
  log('stack-refused ' + n)
  process.stderr.write('GraphQL: This pull request is part of a stack and must be enqueued using the asynchronous merge REST API (mergePullRequest)\\n')
  return true
}
const out = (data) => {
  let text = typeof data === 'string' ? data : JSON.stringify(data)
  if (jq >= 0) text = spawnSync('jq', ['-r', argv[jq + 1]], { input: text, encoding: 'utf8' }).stdout.replace(/\\n$/, '')
  if (text) process.stdout.write(text + '\\n')
  process.exit(0)
}
if (argv[0] === 'event' && argv[1] === 'listen') {
  log('listen ' + argv.slice(2).join(' '))
  appendFileSync(file + '.pids', process.pid + '\\n')
  if (sc.events === 'hang') { process.stderr.write('Listening for events.\\n'); setInterval(() => {}, 1000) }
  else if (sc.events === 'unsupported') { process.stderr.write('Listening for events.\\n'); process.stderr.write('unknown command "event" for "gh"\\n'); process.exit(1) }
  if (sc.events !== 'hang') {
  const calls = existsSync(file + '.listens') ? Number(readFileSync(file + '.listens', 'utf8')) : 0
  writeFileSync(file + '.listens', String(calls + 1))
  if (typeof sc.events === 'number' && calls === 0) {
    setTimeout(() => { process.stdout.write(JSON.stringify({ type: 'com.github.pull_request.state.changed.v1' }) + '\\n'); process.exit(0) }, sc.events)
  } else setTimeout(() => process.exit(8), Number(argv[argv.indexOf('--timeout') + 1]) * 1000)
  }
  await new Promise(() => {})
}
if (argv[0] === 'repo' && argv[1] === 'view') out({ nameWithOwner: 'acme/app', defaultBranchRef: { name: 'main' } })
if (argv[0] === 'pr' && argv[1] === 'merge') {
  if (stack(argv[2])) process.exit(1)
  if (sc.noAutoMerge && argv.includes('--auto')) { process.stderr.write('GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)\\n'); process.exit(1) }
  if (refuse(argv[2])) process.exit(1)
  log('merge ' + argv.slice(2).join(' ')); process.exit(0)
}
if (sc.protection && argv[0] === 'api' && (argv[1] === 'repos/acme/app/branches/main' || argv[1] === 'repos/acme/app/rules/branches/main')) {
  process.stderr.write(sc.protection === 'free-plan' ? 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\\n' : 'gh: Server Error (HTTP 500)\\n')
  process.exit(1)
}
if (argv[0] === 'api' && argv[1] === 'repos/acme/app/branches/main') out({ name: 'main', protection: { required_status_checks: { contexts: sc.classic ?? [] } } })
if (argv[0] === 'api' && argv[1].startsWith('repos/acme/app/rules/branches/')) {
  log('rules ' + argv[1].split('/').pop())
  if (sc.garbleRules && existsSync(file + '.armed-' + sc.garbleRules)) { process.stdout.write('<html>bad gateway</html>\\n'); process.exit(0) }
  out([{ type: 'deletion' }, ...(sc.mergeQueue === false ? [] : [{ type: 'merge_queue' }]), { type: 'required_status_checks', parameters: { required_status_checks: sc.required.map((context) => ({ context, integration_id: 1 })) } }])
}
const asyncPath = argv[0] === 'api' && argv.map((a) => a.split('/')).find((p) => p.slice(0, 4).join('/') === 'repos/acme/app/pulls' && p[5] === 'merge-async')
if (asyncPath) {
  const [, , , , n, , id] = asyncPath
  const h = argv.indexOf('-H')
  const version = h >= 0 ? argv[h + 1] : 'no version'
  if (id) log('merge-async-poll ' + n + ' ' + id + ' ' + version)
  else log('merge-async ' + n + ' ' + argv.filter((a, i) => argv[i - 1] === '-f').join(' ') + ' ' + version)
  const counter = file + '.async-' + n
  const i = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0
  writeFileSync(counter, String(i + 1))
  const replies = sc.async[n]
  const r = replies[Math.min(i, replies.length - 1)]
  if (r === 'enqueued') appendFileSync(file + '.enq-' + n, 'x')
  // 409: a request already pending; gh exits 1 but prints the body, which names that request's uuid.
  if (r === 'conflict') { process.stdout.write(JSON.stringify({ message: 'A merge request is already pending for this pull request', details: { uuid: 'u' + n, merge_method: 'squash', merge_action: 'default', expected_head_sha: 'head' + n } }) + '\\n'); process.stderr.write('gh: A merge request is already pending for this pull request (HTTP 409)\\n'); process.exit(1) }
  out(r === 'pending' ? { status: 'pending', details: { message: 'Merge requested', uuid: 'u' + n, merge_method: 'squash', merge_action: 'default', expected_head_sha: 'head' + n } }
    : r === 'enqueued' ? { status: 'enqueued', details: { message: 'Added to the merge queue' } }
    : r === 'merged' ? { status: 'merged', details: { message: 'Merged', sha: 'sha' + n } }
    : r === 'failed-in-progress' ? { status: 'failed', details: { message: 'Required status check "check" is in progress. Stack merges are atomic, so nothing was merged' } }
    : { status: 'failed', details: { message: 'Required status check "check" is failing' } })
}
const restPr = (n) => ({ number: Number(n), node_id: 'PR_' + n, head: { sha: 'head' + n }, stack: sc.stack?.[n] ?? null })
if (argv[0] === 'api' && /^repos\\/acme\\/app\\/pulls\\/[0-9]+$/.test(argv[1])) out(restPr(argv[1].split('/').pop()))
if (argv[0] === 'api' && argv[1].startsWith('repos/acme/app/pulls?')) { log('list-open'); out(Object.keys(sc.stack ?? {}).map(restPr)) }
if (argv[0] === 'api' && argv[1] === 'graphql') {
  const q = field('query')
  if (q.includes('disablePullRequestAutoMerge')) {
    const n = field('id').replace('PR_', '')
    log('disarm ' + n)
    if (sc.disarm === 'refused') { process.stderr.write('gh: Resource not accessible by integration\\n'); process.exit(1) }
    if (existsSync(file + '.armed-' + n)) unlinkSync(file + '.armed-' + n)
    out({ data: { disablePullRequestAutoMerge: { pullRequest: { number: Number(n) } } } })
  }
  if (q.includes('enablePullRequestAutoMerge')) {
    const n = field('id').replace('PR_', '')
    log('arm-stack ' + n + ' ' + field('head') + ' includeStack=' + q.includes('includeStack:true'))
    if ((sc.stackAutoMerge ?? 'refused') === 'ok') writeFileSync(file + '.armed-' + n, 'x')
    if ((sc.stackAutoMerge ?? 'refused') === 'ok') out({ data: { enablePullRequestAutoMerge: { pullRequest: { number: Number(n), autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' } } } } })
    const m = 'Auto-merge is not supported for stacked pull requests.'
    process.stdout.write(JSON.stringify({ data: { enablePullRequestAutoMerge: null }, errors: [{ message: m }] }) + '\\n')
    process.stderr.write('gh: ' + m + '\\n')
    process.exit(1)
  }
  if (q.startsWith('mutation')) {
    const n = field('id').replace('PR_', '')
    if (stack(n) || refuse(n)) process.exit(1)
    log('enqueue ' + n + ' ' + field('head'))
    appendFileSync(file + '.enq-' + n, 'x')
    out({ data: { enqueuePullRequest: { mergeQueueEntry: { position: 1 } } } })
  }
  const n = field('n')
  const counter = file + '.n-' + n
  const i = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0
  writeFileSync(counter, String(i + 1))
  const steps = sc.prs[n]
  const s = steps[Math.min(i, steps.length - 1)]
  log('poll ' + n)
  if (s === 'error') { process.stderr.write('HTTP 502: bad gateway\\n'); process.exit(1) }
  const queued = s.queued === 'after-enqueue' ? existsSync(file + '.enq-' + n) : !!s.queued
  let id = 1000
  const conclusions = { pass: 'SUCCESS', cancel: 'CANCELLED', timed_out: 'TIMED_OUT', skipped: 'SKIPPED' }
  const run = (name, r) => {
    const o = typeof r === 'string' ? { bucket: r } : r
    return { __typename: 'CheckRun', databaseId: id++, name, status: o.bucket === 'pending' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: o.bucket === 'pending' ? null : conclusions[o.bucket] ?? 'FAILURE', detailsUrl: 'https://ci.example/' + name,
      checkSuite: { workflowRun: { event: o.event ?? 'pull_request', workflow: { name: o.workflow ?? 'ci' } } } }
  }
  const nodes = [
    ...Object.entries(s.checks ?? {}).map(([name, b]) => b === 'status-fail'
      ? { __typename: 'StatusContext', context: name, state: 'FAILURE', targetUrl: 'https://ci.example/' + name }
      : run(name, b)),
    ...Object.entries(s.runsOf ?? {}).flatMap(([name, list]) => list.map((r) => run(name, r))),
  ]
  const suites = [{ status: 'QUEUED', workflowRun: null }, ...Object.entries(s.runs ?? {}).map(([name, status]) => ({ status, workflowRun: { event: 'pull_request', workflow: { name } } })),
    ...(s.suites ?? []).map((x) => ({ status: x.status, conclusion: x.conclusion ?? null, workflowRun: { event: x.event ?? 'pull_request', workflow: { name: x.workflow } } }))]
  out({ data: { repository: { pullRequest: { id: 'PR_' + n, url: 'https://ghes.example/acme/app/pull/' + n, autoMergeRequest: existsSync(file + '.armed-' + n) && !s.armDropped ? { enabledAt: '2026-01-01T00:00:00Z' } : null, state: s.state ?? 'OPEN', mergeStateStatus: s.merge ?? 'BLOCKED', headRefOid: 'head' + n, baseRefName: s.base ?? 'main',
    isInMergeQueue: queued, isMergeQueueEnabled: s.queue ?? true, mergeCommit: s.state === 'MERGED' ? { oid: 'sha' + n } : null,
    commits: { nodes: [{ commit: { checkSuites: { nodes: suites } } }] }, statusCheckRollup: { contexts: { nodes } } } } } })
}
process.stderr.write('shim: unexpected ' + argv.join(' ') + '\\n')
process.exit(64)
`;
export const bin = mkdtempSync(join(tmpdir(), "land-many-bin-"));
writeFileSync(join(bin, "shim.mjs"), shim);
writeFileSync(
  join(bin, "gh"),
  '#!/bin/sh\nexec node "$(dirname "$0")/shim.mjs" "$@"\n',
);
chmodSync(join(bin, "gh"), 0o755);
writeFileSync(join(bin, "gh.cmd"), '@node "%~dp0shim.mjs" %*\r\n');

export interface ScenarioStep {
  state?: string;
  merge?: string;
  base?: string;
  queue?: boolean;
  queued?: boolean | "after-enqueue";
  checks?: Record<string, string>;
  runsOf?: Record<
    string,
    (string | { bucket: string; workflow?: string; event?: string })[]
  >;
  runs?: Record<string, string>;
  suites?: {
    workflow: string;
    event?: string;
    status: string;
    conclusion?: string;
  }[];
  delay?: number;
  armDropped?: boolean;
}
export interface Scenario {
  required?: string[];
  classic?: string[];
  prs?: Record<string, (ScenarioStep | "error")[]>;
  noAutoMerge?: boolean;
  protection?: "free-plan" | "error";
  expected?: Record<string, number>;
  stacked?: number[];
  async?: Record<string, string[]>;
  stack?: Record<string, { number: number; position: number; size: number }>;
  mergeQueue?: boolean;
  stackAutoMerge?: "ok" | "refused";
  disarm?: "refused";
  events?: "unsupported" | "hang" | number;
  garbleRules?: number;
}
export async function landMany(
  scenario: Scenario,
  args?: string[],
): Promise<ExecResult & { log: string[]; pids: number[] }> {
  const dir = mkdtempSync(join(tmpdir(), "land-many-"));
  const file = join(dir, "scenario.json");
  writeFileSync(file, JSON.stringify({ required: ["check"], ...scenario }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: bin + delimiter + (process.env.PATH ?? ""),
    SHIM_SCENARIO: file,
    LAND_MANY_INTERVAL: "",
    LAND_MANY_TIMEOUT: "",
    LAND_MANY_REQUEUES: "",
  };
  const r = await exec(
    process.execPath,
    [
      script,
      ...(args ?? [
        "--interval",
        "1",
        "--timeout",
        "20",
        ...Object.keys(scenario.prs ?? { 1: 0 }),
      ]),
    ],
    { env },
  );
  const log = existsSync(file + ".log")
    ? readFileSync(file + ".log", "utf8")
        .trim()
        .split("\n")
    : [];
  const pids = existsSync(file + ".pids")
    ? readFileSync(file + ".pids", "utf8")
        .trim()
        .split("\n")
        .map(Number)
    : [];
  return { ...r, log, pids };
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const pending: ScenarioStep = { checks: { check: "pending" } };
export const green: ScenarioStep = { checks: { check: "pass" } };
export const queued: ScenarioStep = { ...green, queued: "after-enqueue" };
export const merged: ScenarioStep = { state: "MERGED", merge: "UNKNOWN" };
export const layer = (position: number) => ({ number: 7, position, size: 3 });
export const upper: ScenarioStep = { ...green, base: "feat/lower" };
