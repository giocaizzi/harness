// Shared by tests/land-scripts-sh.test.mjs and tests/land-scripts-ps1.test.mjs: the tests of
// plugins/dev-tools/skills/land/scripts/{land-many,resync-after-squash,verify-merge-only}.{sh,ps1}. land-many runs
// against a scripted `gh` on PATH; resync-after-squash and verify-merge-only against a temp repo with a bare origin. The .sh runs on
// macOS/Linux, the .ps1 on Windows (CI's windows-scripts job), like the scripts themselves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(
  new URL("../plugins/dev-tools/skills/land/scripts/", import.meta.url),
);
export const win = process.platform === "win32";
export const CONCURRENCY = 4;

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
const bin = mkdtempSync(join(tmpdir(), "land-many-bin-"));
writeFileSync(join(bin, "shim.mjs"), shim);
writeFileSync(
  join(bin, "gh"),
  '#!/bin/sh\nexec node "$(dirname "$0")/shim.mjs" "$@"\n',
);
chmodSync(join(bin, "gh"), 0o755);
writeFileSync(join(bin, "gh.cmd"), '@node "%~dp0shim.mjs" %*\r\n');

const runner = (
  kind: string,
  script: string,
  args: string[],
): [string, string[]] =>
  kind === "sh"
    ? ["bash", [join(scripts, `${script}.sh`), ...args]]
    : [
        "pwsh",
        ["-NoProfile", "-File", join(scripts, `${script}.ps1`), ...args],
      ];
export interface ExecResult {
  code: number | null;
  out: string;
  err: string;
  log?: string[];
}
function exec(
  exe: string,
  argv: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(exe, argv, { ...opts, timeout: 30000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (e: Error) => {
      resolve({ code: null, out: stdout, err: stderr + e.message });
    });
    child.on("close", (code) => {
      resolve({ code, out: stdout.replace(/\r\n/g, "\n"), err: stderr });
    });
  });
}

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
async function landMany(
  kind: string,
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
  const [exe, argv] = runner(
    kind,
    "land-many",
    args ?? [
      "--interval",
      "1",
      "--timeout",
      "20",
      ...Object.keys(scenario.prs ?? { 1: 0 }),
    ],
  );
  const r = await exec(exe, argv, { env });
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

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const pending: ScenarioStep = { checks: { check: "pending" } };
const green: ScenarioStep = { checks: { check: "pass" } };
const queued: ScenarioStep = { ...green, queued: "after-enqueue" };
const merged: ScenarioStep = { state: "MERGED", merge: "UNKNOWN" };

export function landManyTests(kind: string): void {
  void test(`${kind} land-many: an event wakes the next round long before the interval`, async () => {
    const t0 = Date.now();
    const r = await landMany(
      kind,
      { prs: { 1: [pending, merged] }, events: 300 },
      ["--interval", "60", "--timeout", "600", "1"],
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, "PR 1: MERGED sha1\n");
    assert.equal(r.err, "");
    assert.ok(Date.now() - t0 < 15000, "waited for the interval");
    const listen = r.log.filter((l) => l.startsWith("listen "));
    assert.equal(listen.length, 1);
    assert.match(
      listen[0] ?? "",
      /--resource https:\/\/ghes\.example\/acme\/app\/pull\/1 /,
    );
    assert.match(
      listen[0] ?? "",
      /--event com\.github\.pull_request\.state\.changed\.v1,/,
    );
    assert.match(listen[0] ?? "", / --timeout 60$/);
  });

  void test(`${kind} land-many: gh event listen unavailable is said once, then each interval polls`, async () => {
    const r = await landMany(kind, {
      prs: { 1: [pending, pending, queued, merged] },
      events: "unsupported",
    });
    assert.equal(r.code, 0, r.err);
    assert.equal(
      r.err.replace(/\r/g, ""),
      'land-many: gh event listen unavailable (unknown command "event" for "gh"), polling every 1s\n',
    );
    assert.equal(r.log.filter((l) => l.startsWith("listen ")).length, 1);
    assert.match(r.out, /^PR 1: MERGED sha1\n$/);
  });

  void test(`${kind} land-many: a listener that ignores its --timeout is stopped at timeout + 5 s, the round still ends`, async () => {
    const r = await landMany(kind, {
      prs: { 1: [pending, merged] },
      events: "hang",
    });
    assert.equal(r.code, 0, r.err);
    assert.equal(
      r.err.replace(/\r/g, ""),
      "land-many: gh event listen unavailable (still running 5s after its timeout), polling every 1s\n",
    );
    assert.equal(r.out, "PR 1: MERGED sha1\n");
    assert.equal(r.pids.length, 1);
    for (let i = 0; i < 20 && r.pids.some(alive); i++)
      await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(r.pids.filter(alive), []);
  });

  void test(`${kind} land-many: no listener outlives the script, with two PRs open`, async () => {
    const r = await landMany(
      kind,
      { prs: { 1: [pending, merged], 2: [pending, merged] }, events: 300 },
      ["--interval", "60", "--timeout", "600", "1", "2"],
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(r.pids.length, 2, "one listener per open PR");
    for (let i = 0; i < 20 && r.pids.some(alive); i++)
      await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(r.pids.filter(alive), []);
  });

  void test(`${kind} land-many: ready PRs are all enqueued in the same poll, then each merges`, async () => {
    const r = await landMany(kind, {
      prs: {
        11: [pending, queued, queued, merged],
        12: [pending, queued, merged],
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^PR 12: MERGED sha12\nPR 11: MERGED sha11\n$/);
    const enq = r.log.filter((l) => l.startsWith("enqueue"));
    assert.deepEqual(enq, ["enqueue 11 head11", "enqueue 12 head12"]);
    assert.ok(
      r.log.indexOf("enqueue 12 head12") < r.log.lastIndexOf("poll 11"),
      "the second PR waited for the first",
    );
  });

  void test(`${kind} land-many: a DIRTY PR is reported at once while the others go on`, async () => {
    const r = await landMany(kind, {
      prs: { 11: [{ merge: "DIRTY" }], 12: [pending, pending, queued, merged] },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /^PR 11: DIRTY\nPR 12: MERGED sha12\n$/);
  });

  void test(`${kind} land-many: any failed check on the head ends the PR with its name and link, required or not`, async () => {
    const r = await landMany(kind, {
      prs: {
        11: [{ checks: { check: "pass", lint: "fail" } }],
        12: [{ checks: { check: "status-fail" } }],
      },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /PR 11: FAILED check lint https:\/\/ci\.example\/lint\n/,
    );
    assert.match(
      r.out,
      /PR 12: FAILED check check https:\/\/ci\.example\/check\n/,
    );
    assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: the required names come from rulesets and classic protection, and a missing one is pending`, async () => {
    const r = await landMany(kind, {
      required: ["build"],
      classic: ["ci"],
      prs: {
        11: [
          { checks: { check: "pending" } },
          { checks: { check: "pending", build: "pass" } },
          {
            checks: { check: "pending", build: "pass", ci: "pass" },
            queued: "after-enqueue",
          },
          merged,
        ],
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("rules")),
      ["rules main"],
    );
    assert.deepEqual(
      r.log
        .filter((l) => l.startsWith("poll") || l.startsWith("enqueue"))
        .slice(0, 4),
      ["poll 11", "poll 11", "poll 11", "enqueue 11 head11"],
    );
  });

  void test(`${kind} land-many: a PR that falls out of the queue is enqueued again, up to the limit`, async () => {
    const back = await landMany(kind, {
      prs: {
        11: [
          green,
          { ...green, queued: true },
          green,
          { ...green, queued: true },
          merged,
        ],
      },
    });
    assert.equal(back.code, 0, back.err);
    assert.equal(back.log.filter((l) => l.startsWith("enqueue")).length, 2);
    const stuck = await landMany(kind, { prs: { 11: [green] } });
    assert.equal(stuck.code, 1, stuck.err);
    assert.match(stuck.out, /PR 11: FAILED left the merge queue 3 times/);
  });

  void test(`${kind} land-many: with a queue BEHIND does not matter; without one it arms auto-merge on the head once, and BEHIND ends the PR`, async () => {
    const q = await landMany(kind, {
      prs: { 11: [{ ...queued, merge: "BEHIND" }, merged] },
    });
    assert.equal(q.code, 0, q.err);
    assert.deepEqual(
      q.log.filter((l) => l.startsWith("enqueue")),
      ["enqueue 11 head11"],
    );
    const r = await landMany(kind, {
      prs: {
        11: [{ ...green, queue: false }, { ...green, queue: false }, merged],
        12: [{ ...green, queue: false, merge: "BEHIND" }],
      },
    });
    assert.equal(r.code, 1, r.err);
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("merge")),
      ["merge 11 --auto --squash --match-head-commit head11"],
    );
    assert.match(r.out, /PR 12: BEHIND\n/);
    assert.match(r.out, /PR 11: MERGED sha11\n/);
  });

  void test(`${kind} land-many: where auto-merge is not allowed it merges directly once every check passed`, async () => {
    const r = await landMany(kind, {
      noAutoMerge: true,
      prs: {
        11: [
          { checks: { check: "pass", e2e: "pending" }, queue: false },
          { checks: { check: "pass", e2e: "pass" }, queue: false },
          merged,
        ],
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("merge")),
      ["merge 11 --squash --match-head-commit head11"],
    );
  });

  void test(`${kind} land-many: the Free-plan 403 on branch protection means no required checks, so it merges directly once every check passed`, async () => {
    const r = await landMany(kind, {
      noAutoMerge: true,
      protection: "free-plan",
      prs: {
        11: [
          { checks: { check: "pass", e2e: "pending" }, queue: false },
          { checks: { check: "pass", e2e: "pass" }, queue: false },
          merged,
        ],
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("merge")),
      ["merge 11 --squash --match-head-commit head11"],
    );
    assert.doesNotMatch(r.out, /ERROR/);
  });

  void test(`${kind} land-many: the Free-plan 403 still lets a failing check block the PR`, async () => {
    const r = await landMany(kind, {
      noAutoMerge: true,
      protection: "free-plan",
      prs: { 11: [{ checks: { check: "pass", e2e: "fail" }, queue: false }] },
    });
    assert.equal(r.code, 1);
    assert.match(r.out, /PR 11: FAILED check e2e /);
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("merge")),
      [],
    );
  });

  void test(`${kind} land-many: any other branch-protection API error is still a gh failure`, async () => {
    const r = await landMany(kind, {
      protection: "error",
      prs: { 11: [{ checks: { check: "pass" }, queue: false }] },
    });
    assert.equal(r.code, 1);
    assert.match(r.out, /PR 11: ERROR gh: Server Error \(HTTP 500\)/);
  });

  void test(`${kind} land-many: a workflow run still running on the head holds the enqueue, even with the required checks green`, async () => {
    const r = await landMany(kind, {
      prs: {
        11: [
          { ...green, runs: { e2e: "IN_PROGRESS", ci: "COMPLETED" } },
          { ...green, runs: { deploy: "WAITING" } },
          queued,
          merged,
        ],
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      r.log
        .filter((l) => l.startsWith("poll") || l.startsWith("enqueue"))
        .slice(0, 4),
      ["poll 11", "poll 11", "poll 11", "enqueue 11 head11"],
    );
  });

  void test(`${kind} land-many: without a queue it never arms or merges while a run is in progress, and TIMEOUT names the run`, async () => {
    const r = await landMany(
      kind,
      {
        prs: {
          11: [
            {
              ...green,
              queue: false,
              runs: { e2e: "IN_PROGRESS", ci: "COMPLETED" },
            },
          ],
          12: [{ ...green, queue: false, runs: { e2e: "QUEUED" } }],
        },
      },
      ["--interval", "1", "--timeout", "2", "11", "12"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /PR 11: TIMEOUT after 2s, OPEN BLOCKED, running: e2e\n/,
    );
    assert.match(
      r.out,
      /PR 12: TIMEOUT after 2s, OPEN BLOCKED, running: e2e\n/,
    );
    assert.ok(!r.log.some((l) => l.startsWith("merge")));
  });

  const title = "Validate PR title";
  const of = (
    ...list: NonNullable<ScenarioStep["runsOf"]>[string]
  ): ScenarioStep => ({ runsOf: { [title]: list } });

  void test(`${kind} land-many: a cancelled run superseded by a newer run of the same check is ignored`, async () => {
    const r = await landMany(kind, {
      required: [title],
      prs: {
        11: [
          of("cancel", "pass"),
          { ...of("cancel", "pass"), queued: "after-enqueue" },
          merged,
        ],
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^PR 11: MERGED sha11\n$/);
    assert.ok(r.log.includes("enqueue 11 head11"));
  });

  void test(`${kind} land-many: a cancelled newest run still fails, even after an older pass`, async () => {
    const r = await landMany(kind, {
      required: [title],
      prs: { 11: [of("pass", "cancel")] },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /PR 11: FAILED check Validate PR title /);
    assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: an older failure or timeout still fails the PR behind a newer pass`, async () => {
    for (const bucket of ["fail", "timed_out"]) {
      const r = await landMany(kind, {
        required: [title],
        prs: { 11: [of(bucket, "pass")] },
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.out, /PR 11: FAILED check Validate PR title /);
      assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
    }
  });

  void test(`${kind} land-many: an older cancelled run behind a newest pending one waits, never fails`, async () => {
    const r = await landMany(
      kind,
      { required: [title], prs: { 11: [of("cancel", "pending")] } },
      ["--interval", "1", "--timeout", "2", "11"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 11: TIMEOUT after 2s, OPEN BLOCKED, pending: Validate PR title\n$/,
    );
    assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: a cancelled run is superseded only by a run of the same workflow and event`, async () => {
    for (const [odd, other] of [
      [
        { bucket: "cancel", workflow: "pr" },
        { bucket: "pass", workflow: "other" },
      ],
      [
        { bucket: "cancel", event: "push" },
        { bucket: "pass", workflow: "ci" },
      ],
    ] as const) {
      const r = await landMany(kind, {
        required: [title],
        prs: { 11: [of(odd, other)] },
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.out, /PR 11: FAILED check Validate PR title /);
    }
  });

  void test(`${kind} land-many: a newer skipped run never supersedes a cancelled one`, async () => {
    const r = await landMany(kind, {
      required: [title],
      prs: { 11: [of("cancel", "skipped")] },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /PR 11: FAILED check Validate PR title /);
    assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: names holding a slash do not collide in the supersede key`, async () => {
    const r = await landMany(kind, {
      required: [title],
      prs: {
        11: [
          {
            runsOf: {
              a: [{ bucket: "cancel", workflow: "b/c" }],
              "a/b": [{ bucket: "pass", workflow: "c" }],
            },
          },
        ],
      },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /PR 11: FAILED check a /);
  });

  const running = { workflow: "ci", status: "IN_PROGRESS" };

  void test(`${kind} land-many: a cancelled newest run waits while its workflow and event still run on the head`, async () => {
    const r = await landMany(
      kind,
      {
        required: [title],
        prs: { 11: [{ ...of("cancel"), suites: [running] }] },
      },
      ["--interval", "1", "--timeout", "2", "11"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 11: TIMEOUT after 2s, OPEN BLOCKED, pending: Validate PR title\n$/,
    );
    assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: a cancelled newest run fails when another workflow or event is the one running`, async () => {
    // The verdict runs before the running-workflow step, so the cancel still fails the PR.
    for (const other of [
      { ...running, workflow: "other" },
      { ...running, event: "push" },
    ]) {
      const r = await landMany(kind, {
        required: [title],
        prs: { 11: [{ ...of("cancel"), suites: [other] }] },
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.out, /PR 11: FAILED check Validate PR title /);
    }
  });

  void test(`${kind} land-many: a cancelled newest run fails once its workflow completed with no newer check run`, async () => {
    const r = await landMany(
      kind,
      {
        required: [title],
        prs: {
          11: [
            { ...of("cancel"), suites: [running] },
            { ...of("cancel"), suites: [{ ...running, status: "COMPLETED" }] },
          ],
        },
      },
      ["--interval", "1", "--timeout", "5", "11"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /^PR 11: FAILED check Validate PR title /);
    assert.ok(!r.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: a completed cancelled workflow suite does not hold the PR, a running older one does`, async () => {
    const done = { workflow: "ci", status: "COMPLETED" };
    const ok = await landMany(kind, {
      prs: {
        11: [
          {
            ...green,
            suites: [
              { ...done, conclusion: "CANCELLED" },
              { ...done, conclusion: "SUCCESS" },
            ],
          },
          { ...green, queued: "after-enqueue" },
          merged,
        ],
      },
    });
    assert.equal(ok.code, 0, ok.err);
    assert.ok(ok.log.includes("enqueue 11 head11"));
    const held = await landMany(
      kind,
      {
        prs: {
          11: [
            {
              ...green,
              suites: [
                { workflow: "ci", status: "IN_PROGRESS" },
                { ...done, conclusion: "SUCCESS" },
              ],
            },
          ],
        },
      },
      ["--interval", "1", "--timeout", "2", "11"],
    );
    assert.equal(held.code, 1, held.err);
    assert.match(
      held.out,
      /PR 11: TIMEOUT after 2s, OPEN BLOCKED, running: ci\n/,
    );
    assert.ok(!held.log.some((l) => l.startsWith("enqueue")));
  });

  void test(`${kind} land-many: gh's "required check is expected" refusal waits like a pending check, and TIMEOUT names it`, async () => {
    const q = await landMany(kind, {
      expected: { 11: 3 },
      prs: { 11: [queued, queued, queued, queued, queued, merged] },
    });
    assert.equal(q.code, 0, q.err + q.out);
    assert.equal(q.log.filter((l) => l.startsWith("refused")).length, 3);
    assert.deepEqual(
      q.log.filter((l) => l.startsWith("enqueue")),
      ["enqueue 11 head11"],
    );
    const r = await landMany(
      kind,
      { expected: { 11: 99 }, prs: { 11: [{ ...green, queue: false }] } },
      ["--interval", "1", "--timeout", "3", "11"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 11: TIMEOUT after 3s, OPEN BLOCKED, waiting: GraphQL: Required status check "check" is expected\. \(mergePullRequest\)\n$/,
    );
    assert.ok(!r.log.some((l) => l.startsWith("merge")));
  });

  void test(`${kind} land-many: a PR based on another branch is STACKED, never merged into it`, async () => {
    const r = await landMany(kind, {
      prs: { 11: [{ ...green, base: "feat/schema", queue: false }] },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /^PR 11: STACKED on feat\/schema: retarget it/);
    assert.ok(
      !r.log.some((l) => l.startsWith("merge") || l.startsWith("enqueue")),
    );
  });

  const v = "X-GitHub-Api-Version: 2026-03-10";
  const layer = (position: number) => ({ number: 7, position, size: 3 });
  const upper: ScenarioStep = { ...green, base: "feat/lower" };
  void test(`${kind} land-many: a stacked layer batch makes one merge-async on the top layer, never STACKED`, async () => {
    const r = await landMany(kind, {
      stack: { 11: layer(1), 12: layer(2), 13: layer(3) },
      async: { 13: ["pending", "enqueued"] },
      prs: {
        11: [queued, queued, queued, merged],
        12: [upper, upper, upper, merged],
        13: [upper, { ...upper, queued: "after-enqueue" }, merged],
      },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.doesNotMatch(r.out, /STACKED/);
    assert.deepEqual(
      r.log.filter((l) => /^(merge-async|enqueue|merge )/.test(l)),
      [
        "enqueue 11 head11",
        `merge-async 13 merge_action=merge_queue sha=head13 ${v}`,
        `merge-async-poll 13 u13 ${v}`,
      ],
    );
  });

  void test(`${kind} land-many: a layer outside the batch is merged through its stack's top layer, without a queue by the default branch's rules`, async () => {
    const r = await landMany(kind, {
      stack: { 12: layer(2), 13: layer(3) },
      mergeQueue: false,
      async: { 13: ["merged"] },
      prs: { 12: [upper, merged] },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(r.out, "PR 12: MERGED sha13\n");
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("merge-async")),
      [
        `merge-async 13 merge_action=default merge_method=squash sha=head13 ${v}`,
      ],
    );
  });

  void test(`${kind} land-many: a merge-async failed on a required check in progress is requested again, not ended`, async () => {
    const r = await landMany(kind, {
      stack: { 13: layer(3) },
      async: { 13: ["failed-in-progress", "pending", "enqueued"] },
      prs: {
        13: [
          upper,
          upper,
          upper,
          { ...upper, queued: "after-enqueue" },
          merged,
        ],
      },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(r.out, "PR 13: MERGED sha13\n");
    assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 2);
  });

  void test(`${kind} land-many: a layer based on a branch but outside any stack is still STACKED`, async () => {
    const r = await landMany(kind, { stack: {}, prs: { 11: [upper] } });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /^PR 11: STACKED on feat\/lower: retarget it/);
    assert.ok(!r.log.some((l) => /^(merge|enqueue)/.test(l)));
  });

  void test(`${kind} land-many: a PR gh refuses as part of a stack goes through merge-async, enqueued with a queue, merged without one`, async () => {
    const r = await landMany(kind, {
      stacked: [11, 12],
      async: {
        11: ["pending", "enqueued"],
        12: ["pending", "pending", "merged"],
      },
      prs: {
        11: [queued, queued, queued, merged],
        12: [{ ...green, queue: false }],
      },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /^PR 12: MERGED sha12\nPR 11: MERGED sha11\n$/);
    assert.deepEqual(
      r.log.filter((l) =>
        /^(stack-refused|merge-async|enqueue|merge )/.test(l),
      ),
      [
        "stack-refused 11",
        `merge-async 11 merge_action=merge_queue sha=head11 ${v}`,
        "stack-refused 12",
        `merge-async 12 merge_action=default merge_method=squash sha=head12 ${v}`,
        `merge-async-poll 11 u11 ${v}`,
        `merge-async-poll 12 u12 ${v}`,
        `merge-async-poll 12 u12 ${v}`,
      ],
    );
  });

  void test(`${kind} land-many: auto-merge armed on a stack's top layer with includeStack replaces the merge-async request`, async () => {
    const r = await landMany(kind, {
      stackAutoMerge: "ok",
      stack: { 12: layer(1), 13: layer(2) },
      prs: {
        12: [upper, upper, upper, merged],
        13: [upper, upper, merged],
      },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.match(r.out, /PR 13: MERGED sha13\n/);
    assert.match(r.out, /PR 12: MERGED sha12\n/);
    assert.deepEqual(
      r.log.filter((l) => /^(arm-stack|merge-async|enqueue|merge )/.test(l)),
      ["arm-stack 13 head13 includeStack=true"],
    );
  });

  const failing: ScenarioStep = {
    checks: { check: "fail" },
    base: "feat/lower",
  };
  const short = ["--interval", "1", "--timeout", "4", "13"];
  void test(`${kind} land-many: an armed native stack whose required check fails ends FAILED, never TIMEOUT, and is disarmed`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stack: { 13: layer(2) },
        prs: { 13: [failing] },
      },
      short,
    );
    assert.equal(r.code, 1, r.err);
    assert.equal(
      r.out,
      "PR 13: FAILED check check https://ci.example/check (auto-merge disarmed)\n",
    );
    assert.deepEqual(
      r.log.filter((l) => /^(arm-stack|disarm)/.test(l)),
      ["arm-stack 13 head13 includeStack=true", "disarm 13"],
    );
  });

  void test(`${kind} land-many: a layer whose armed top layer is outside the batch ends FAILED on the top's failing check`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stack: { 12: layer(1), 13: layer(2) },
        prs: { 12: [upper], 13: [failing] },
      },
      ["--interval", "1", "--timeout", "4", "12"],
    );
    assert.equal(r.code, 1, r.err);
    assert.equal(
      r.out,
      "PR 12: FAILED check check https://ci.example/check (auto-merge disarmed)\n",
    );
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("disarm")),
      ["disarm 13"],
    );
  });

  void test(`${kind} land-many: an armed native stack with a conflict ends DIRTY and is disarmed`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stack: { 13: layer(2) },
        prs: { 13: [upper, { ...upper, merge: "DIRTY" }] },
      },
      short,
    );
    assert.equal(r.code, 1, r.err);
    assert.equal(r.out, "PR 13: DIRTY (auto-merge disarmed)\n");
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("disarm")),
      ["disarm 13"],
    );
  });

  void test(`${kind} land-many: a failing disarm is reported on the line, never fatal`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        disarm: "refused",
        stack: { 13: layer(2) },
        prs: { 13: [failing] },
      },
      short,
    );
    assert.equal(r.code, 1, r.err);
    assert.equal(
      r.out,
      "PR 13: FAILED check check https://ci.example/check (auto-merge still armed: gh: Resource not accessible by integration)\n",
    );
  });

  void test(`${kind} land-many: a TIMEOUT of an armed stack disarms it`, async () => {
    const r = await landMany(
      kind,
      { stackAutoMerge: "ok", stack: { 13: layer(2) }, prs: { 13: [upper] } },
      ["--interval", "1", "--timeout", "3", "13"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 13: TIMEOUT after 3s, OPEN \S+, auto-merge armed on stack top 13 \(auto-merge disarmed\)\n$/,
    );
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("disarm")),
      ["disarm 13"],
    );
  });

  void test(`${kind} land-many: an armed stack whose auto-merge GitHub dropped falls back to one merge-async request`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stack: { 13: layer(2) },
        async: { 13: ["merged"] },
        prs: { 13: [upper, { ...upper, armDropped: true }] },
      },
      short,
    );
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(r.out, "PR 13: MERGED sha13\n");
    assert.deepEqual(
      r.log.filter((l) => /^(arm-stack|merge-async|disarm)/.test(l)),
      [
        "arm-stack 13 head13 includeStack=true",
        `merge-async 13 merge_action=merge_queue sha=head13 ${v}`,
      ],
    );
  });

  // An armed stack that ends ERROR (three failed reads in a row) is disarmed, like one that ends FAILED, DIRTY or TIMEOUT.
  void test(`${kind} land-many: an armed stack that ends ERROR is disarmed`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stack: { 13: layer(2) },
        prs: { 13: [upper, "error"] },
      },
      ["--interval", "1", "--timeout", "15", "13"],
    );
    assert.equal(r.code, 1, r.err);
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("disarm")),
      ["disarm 13"],
    );
    assert.match(r.out, /^PR 13: ERROR .+ \(auto-merge disarmed\)\n$/);
  });

  // ps1 only (the sh script has no `finally`; its TERM trap is tested below): a rules reply that is not JSON makes
  // ConvertFrom-Json throw on the armed round, a terminating error that reaches the outer `finally`, which disarms the
  // stack still armed.
  if (kind === "ps1")
    void test(`${kind} land-many: a terminating error disarms an armed stack in the finally`, async () => {
      const r = await landMany(
        kind,
        {
          stackAutoMerge: "ok",
          garbleRules: 13,
          stack: { 13: layer(2) },
          prs: { 13: [upper] },
        },
        ["--interval", "1", "--timeout", "15", "13"],
      );
      assert.notEqual(r.code, 0, r.err);
      assert.equal(r.out, "");
      assert.deepEqual(
        r.log.filter((l) => /^(arm-stack|disarm)/.test(l)),
        ["arm-stack 13 head13 includeStack=true", "disarm 13"],
      );
      assert.match(
        r.err,
        /land-many: stack top 13 on exit \(auto-merge disarmed\)/,
      );
    });

  // A PR whose first read failed has no url: it gets no listener (a `--resource -` listen fails and turns events off),
  // and a round with nothing to listen on sleeps instead of spinning to the listener's hard limit.
  void test(`${kind} land-many: a PR not read yet gets no listener, and the round still sleeps`, async () => {
    const r = await landMany(kind, { prs: { 1: ["error", pending, merged] } });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, "");
    assert.equal(r.out, "PR 1: MERGED sha1\n");
    const listens = r.log.filter((l) => l.startsWith("listen "));
    assert.ok(listens.length > 0);
    for (const l of listens)
      assert.match(
        l,
        /--resource https:\/\/ghes\.example\/acme\/app\/pull\/1 /,
      );
    assert.ok(
      r.log.indexOf(listens[0] ?? "") >
        r.log.indexOf("poll 1", r.log.indexOf("poll 1") + 1),
      "listened before the first good read",
    );
  });

  // A layer whose armed top layer, outside the batch, was closed is not CLOSED itself: it is open, so it fails with
  // the in-batch wording, and there is nothing left to disarm.
  void test(`${kind} land-many: a layer whose armed top layer closed fails naming the top layer`, async () => {
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stack: { 12: layer(1), 13: layer(2) },
        prs: { 12: [upper], 13: [upper, { ...upper, state: "CLOSED" }] },
      },
      ["--interval", "1", "--timeout", "15", "12"],
    );
    assert.equal(r.code, 1, r.err);
    assert.equal(
      r.out,
      "PR 12: FAILED its stack's top layer 13 ended first (CLOSED)\n",
    );
    assert.deepEqual(
      r.log.filter((l) => l.startsWith("disarm")),
      [],
    );
  });

  // A PR on the default branch, without a merge queue, that gh refuses as part of a stack arms itself; once GitHub
  // drops that arming, its merge is requested again.
  void test(`${kind} land-many: a self-armed stack without a queue whose arming dropped goes back to merge-async`, async () => {
    const noQueue: ScenarioStep = { ...green, queue: false };
    const r = await landMany(
      kind,
      {
        stackAutoMerge: "ok",
        stacked: [11],
        async: { 11: ["merged"] },
        prs: { 11: [noQueue, { ...noQueue, armDropped: true }] },
      },
      ["--interval", "1", "--timeout", "15", "11"],
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 1);
    assert.equal(r.out, "PR 11: MERGED sha11\n");
  });

  // sh only (the .ps1 disarms in its `finally`, which a signal cannot be sent to portably): run PR 13 armed as a stack
  // top, send TERM once it is armed, and return the exit code, stderr and the shim's disarm calls.
  const terminated = async (
    scenario: Record<string, unknown>,
  ): Promise<{ code: number | null; err: string; disarms: string[] }> => {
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
    const [exe, argv] = runner(kind, "land-many", [
      "--interval",
      "1",
      "--timeout",
      "60",
      "13",
    ]);
    const child = spawn(exe, argv, { env });
    let err = "";
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString("utf8");
    });
    const closed = new Promise<number | null>((resolve) => {
      child.on("close", (code) => {
        resolve(code);
      });
    });
    const logged = (): string =>
      existsSync(file + ".log") ? readFileSync(file + ".log", "utf8") : "";
    for (let i = 0; i < 100 && !logged().includes("arm-stack"); i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.match(logged(), /arm-stack 13 /);
    child.kill("SIGTERM");
    const code = await closed;
    const disarms = logged()
      .trim()
      .split("\n")
      .filter((l) => l.startsWith("disarm"));
    return { code, err, disarms };
  };

  if (kind === "sh")
    void test(`${kind} land-many: TERM disarms an armed stack not done yet`, async () => {
      const r = await terminated({
        stackAutoMerge: "ok",
        stack: { 13: layer(2) },
        prs: { 13: [upper] },
      });
      assert.equal(r.code, 143, r.err);
      assert.deepEqual(r.disarms, ["disarm 13"]);
      assert.match(
        r.err,
        /land-many: stack top 13 on exit \(auto-merge disarmed\)/,
      );
    });

  // A disarm on exit that gh refuses says so (the `finish` suffix), never that the stack was disarmed.
  if (kind === "sh")
    void test(`${kind} land-many: a refused disarm on TERM is reported still armed`, async () => {
      const r = await terminated({
        stackAutoMerge: "ok",
        disarm: "refused",
        stack: { 13: layer(2) },
        prs: { 13: [upper] },
      });
      assert.equal(r.code, 143, r.err);
      assert.deepEqual(r.disarms, ["disarm 13"]);
      assert.match(
        r.err,
        /land-many: stack top 13 on exit \(auto-merge still armed: .+\)/,
      );
      assert.doesNotMatch(r.err, /auto-merge disarmed/);
    });

  void test(`${kind} land-many: a PR gh refuses as part of a stack arms itself with includeStack, no merge-async`, async () => {
    const r = await landMany(kind, {
      stackAutoMerge: "ok",
      stacked: [11],
      prs: { 11: [green, green, merged] },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(r.out, "PR 11: MERGED sha11\n");
    assert.deepEqual(
      r.log.filter((l) =>
        /^(stack-refused|arm-stack|merge-async|enqueue|merge )/.test(l),
      ),
      ["stack-refused 11", "arm-stack 11 head11 includeStack=true"],
    );
  });

  void test(`${kind} land-many: a refused arming is tried once, then merge-async goes out as before`, async () => {
    const r = await landMany(kind, {
      stacked: [11],
      async: { 11: ["pending", "pending", "merged"] },
      prs: { 11: [green] },
    });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(r.out, "PR 11: MERGED sha11\n");
    assert.deepEqual(
      r.log.filter((l) => /^(arm-stack|merge-async )/.test(l)),
      [
        "arm-stack 11 head11 includeStack=true",
        `merge-async 11 merge_action=merge_queue sha=head11 ${v}`,
      ],
    );
  });

  void test(`${kind} land-many: a failed merge-async request ends the PR with its message`, async () => {
    const r = await landMany(kind, {
      stacked: [11],
      async: { 11: ["pending", "failed"] },
      prs: { 11: [green] },
    });
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 11: FAILED merge-async: Required status check "check" is failing\n$/,
    );
  });

  void test(`${kind} land-many: a merge-async 409 polls the pending request it names, never a new one`, async () => {
    const r = await landMany(kind, {
      stacked: [11],
      async: { 11: ["conflict", "merged"] },
      prs: { 11: [green] },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^PR 11: MERGED sha11\n$/);
    assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 1);
    assert.ok(
      r.log.some((l) => l.startsWith("merge-async-poll 11 u11 ")),
      r.log.join("\n"),
    );
  });

  void test(`${kind} land-many: a merge-async request still pending at the deadline is a TIMEOUT naming it, never an ERROR`, async () => {
    const r = await landMany(
      kind,
      { stacked: [11], async: { 11: ["pending"] }, prs: { 11: [green] } },
      ["--interval", "1", "--timeout", "4", "11"],
    );
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 11: TIMEOUT after 4s, OPEN BLOCKED, merge-async pending u11\n$/,
    );
    assert.equal(r.log.filter((l) => l.startsWith("merge-async ")).length, 1);
  });

  void test(`${kind} land-many: a PR outside a stack never calls merge-async`, async () => {
    const r = await landMany(kind, {
      stacked: [],
      async: {},
      prs: { 11: [queued, merged], 12: [{ ...green, queue: false }, merged] },
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      r.log.filter((l) =>
        /^(stack-refused|merge-async|enqueue|merge )/.test(l),
      ),
      [
        "enqueue 11 head11",
        "merge 12 --auto --squash --match-head-commit head12",
      ],
    );
  });

  void test(`${kind} land-many: gh failing 3 polls in a row is an ERROR`, async () => {
    const r = await landMany(kind, { prs: { 12: ["error"] } });
    assert.equal(r.code, 1, r.err);
    assert.match(r.out, /^PR 12: ERROR HTTP 502: bad gateway\n$/);
  });

  void test(`${kind} land-many: the timeout ends every open PR with its last state`, async () => {
    const r = await landMany(kind, { prs: { 11: [pending] } }, [
      "--interval",
      "1",
      "--timeout",
      "1",
      "11",
    ]);
    assert.equal(r.code, 1, r.err);
    assert.match(
      r.out,
      /^PR 11: TIMEOUT after 1s, OPEN BLOCKED, pending: check\n$/,
    );
  });

  void test(`${kind} land-many: bad arguments exit 2`, async () => {
    for (const args of [
      [],
      ["--interval"],
      ["--timeout", "0", "1"],
      ["abc"],
      ["1", "-x"],
      ["012"],
    ]) {
      assert.equal(
        (await landMany(kind, {}, args)).code,
        2,
        JSON.stringify(args),
      );
    }
  });
}

// A repo with a bare origin: main gets the integration branch squash-merged (and one more commit), and
// `feature` was cut from the integration branch's last commit and moved on.
export interface RepoContext {
  work: string;
  env: NodeJS.ProcessEnv;
  git: (...a: string[]) => string;
  last: string;
}
function repo(
  onFeature?: (ctx: {
    put: (f: string, text: string, msg: string) => void;
    git: (...a: string[]) => string;
    work: string;
  }) => void,
): RepoContext {
  const dir = mkdtempSync(join(tmpdir(), "resync-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: win ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const work = join(dir, "work");
  const git = (...a: string[]): string =>
    execFileSync("git", a, { cwd: work, env, encoding: "utf8" }).trim();
  execFileSync(
    "git",
    ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")],
    { env },
  );
  execFileSync("git", ["clone", "-q", join(dir, "origin.git"), work], {
    env,
    stdio: "ignore",
  });
  const put = (f: string, text: string, msg: string): void => {
    writeFileSync(join(work, f), text);
    git("add", f);
    git("commit", "-q", "-m", msg);
  };
  git("checkout", "-q", "-b", "main");
  put("a.txt", "a0\n", "base");
  git("push", "-q", "-u", "origin", "main");
  git("checkout", "-q", "-b", "integration");
  put("a.txt", "a1\n", "i1");
  put("b.txt", "b1\n", "i2");
  put("m.txt", "m1\nm2\nm3\nm4\nm5\n", "i3");
  const last = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "feature");
  put("c.txt", "c1\n", "f1");
  git("checkout", "-q", "main");
  git("merge", "-q", "--squash", "integration");
  git("commit", "-q", "-m", "squash integration");
  put("d.txt", "d1\n", "main moves on");
  git("push", "-q", "origin", "main");
  git("remote", "set-head", "origin", "main");
  git("checkout", "-q", "feature");
  onFeature?.({ put, git, work });
  return { work, env, git, last };
}

export function resyncTests(kind: string): void {
  const resync = (
    r: RepoContext,
    args: string[],
    cwd = r.work,
  ): Promise<ExecResult> => {
    const [exe, argv] = runner(kind, "resync-after-squash", args);
    return exec(exe, argv, { cwd, env: r.env });
  };

  void test(`${kind} resync-after-squash: merges only the base's changes and proves it`, async () => {
    const r = repo();
    const res = await resync(r, [r.last]);
    assert.equal(res.code, 0, res.err + res.out);
    assert.match(res.out, /proven/);
    assert.match(
      res.out,
      /files changed by the merge.*\n {2}d\.txt\nfiles the base changed/,
    );
    assert.equal(
      r.git("rev-parse", "HEAD^2"),
      r.git("rev-parse", "origin/main"),
    );
    assert.equal(r.git("show", "HEAD:c.txt"), "c1");
    assert.equal(r.git("show", "HEAD:d.txt"), "d1");
    assert.equal(r.git("status", "--porcelain"), "");
    const again = await resync(r, [r.last, "main"]);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /already up to date/);
  });

  void test(`${kind} resync-after-squash: diff.relative and a subdirectory do not drop the base's changes`, async () => {
    // From sub/ with diff.relative set, a diff run there would carry none of d.txt.
    const r = repo(({ git, work }) => {
      mkdirSync(join(work, "sub"));
      writeFileSync(join(work, "sub", "x.txt"), "x\n");
      git("add", "sub/x.txt");
      git("commit", "-q", "-m", "sub");
      git("config", "diff.relative", "true");
    });
    const res = await resync(r, [r.last], join(r.work, "sub"));
    assert.equal(res.code, 0, res.err + res.out);
    assert.equal(r.git("show", "HEAD:d.txt"), "d1");
    assert.match(
      res.out,
      /files changed by the merge.*\n {2}d\.txt\nfiles the base changed/,
    );
  });

  // onMain(git, put) adds one more commit to origin/main after the squash, from the feature branch's checkout.
  const baseMoves =
    (
      onMain: (
        git: (...a: string[]) => string,
        put: (f: string, text: string, msg: string) => void,
      ) => void,
      config: Record<string, string>,
    ) =>
    ({
      git,
      put,
    }: {
      git: (...a: string[]) => string;
      put: (f: string, text: string, msg: string) => void;
    }) => {
      git("checkout", "-q", "main");
      onMain(git, put);
      git("push", "-q", "origin", "main");
      git("checkout", "-q", "feature");
      for (const [k, v] of Object.entries(config)) git("config", k, v);
    };

  void test(`${kind} resync-after-squash: diff.context=0 does not break the patch`, async () => {
    // m.txt is in the integration sha already, so the patch edits it mid-file: with no context git apply refuses it.
    const r = repo(
      baseMoves(
        (git, put) => {
          put("m.txt", "m1\nm2\nM3\nm4\nm5\n", "edit m");
        },
        { "diff.context": "0" },
      ),
    );
    const res = await resync(r, [r.last]);
    assert.equal(res.code, 0, res.err + res.out);
    assert.equal(r.git("show", "HEAD:m.txt"), "m1\nm2\nM3\nm4\nm5");
  });

  for (const [name, config] of [
    ["diff.ignoreSubmodules=all", { "diff.ignoreSubmodules": "all" }],
    ["diff.submodule=log", { "diff.submodule": "log" }],
  ] as const) {
    void test(`${kind} resync-after-squash: ${name} does not drop a submodule pointer the base added`, async () => {
      const r = repo(
        baseMoves((git) => {
          git(
            "update-index",
            "--add",
            "--cacheinfo",
            `160000,${"a".repeat(40)},mod`,
          );
          git("commit", "-q", "-m", "add mod");
        }, config),
      );
      const res = await resync(r, [r.last]);
      assert.equal(res.code, 0, res.err + res.out);
      assert.equal(r.git("rev-parse", "HEAD:mod"), "a".repeat(40));
    });
  }

  void test(`${kind} resync-after-squash: refuses a sha the branch lacks, a dirty tree and bad arguments`, async () => {
    const r = repo();
    const other = r.git("rev-parse", "origin/main");
    const lacks = await resync(r, [other]);
    assert.equal(lacks.code, 1);
    assert.match(lacks.err, /does not contain/);
    assert.equal((await resync(r, [])).code, 2);
    assert.equal((await resync(r, ["-h"])).code, 2);
    const inject = await resync(r, [r.last, "--upload-pack=touch X;false"]);
    assert.equal(inject.code, 2);
    assert.equal(existsSync(join(r.work, "X")), false);
    writeFileSync(join(r.work, "c.txt"), "dirty\n");
    const dirty = await resync(r, [r.last]);
    assert.equal(dirty.code, 1);
    assert.match(dirty.err, /uncommitted changes/);
  });

  void test(`${kind} resync-after-squash: a patch that does not apply aborts the merge`, async () => {
    const r = repo(({ put }) => {
      put("d.txt", "mine\n", "branch adds d too");
    });
    const head = r.git("rev-parse", "HEAD");
    const res = await resync(r, [r.last]);
    assert.equal(res.code, 1, res.out);
    assert.match(res.err, /do not apply/);
    assert.equal(r.git("rev-parse", "HEAD"), head);
    assert.equal(r.git("status", "--porcelain"), "");
    assert.equal(existsSync(join(r.work, ".git", "MERGE_HEAD")), false);
  });

  void test(`${kind} resync-after-squash: a failed file-list proof resets the merge commit away`, async () => {
    // A pre-commit hook slips another file into the merge commit, so the lists differ.
    const r = repo(({ work }) => {
      writeFileSync(
        join(work, ".git", "hooks", "pre-commit"),
        "#!/bin/sh\necho extra > e.txt && git add e.txt\n",
      );
      chmodSync(join(work, ".git", "hooks", "pre-commit"), 0o755);
    });
    const head = r.git("rev-parse", "HEAD");
    const res = await resync(r, [r.last]);
    assert.equal(res.code, 1, res.out);
    assert.match(res.err, /the lists differ/);
    assert.equal(r.git("rev-parse", "HEAD"), head);
  });
}

// A repo with a bare origin. main commits `base` (plus a gitlink `mod` at `gitlink` when given) and is pushed with
// origin/HEAD set; `feature` then commits `pr` and is the approved head; main then commits `main` and is pushed.
// onFeature runs on feature after that, with origin/main fetched. Values are strings or Buffers; `pr` may instead be a
// function that makes the PR commit itself.
const gitmodules = (extra = "") =>
  `[submodule "mod"]\n\tpath = mod\n\turl = ./mod\n${extra}`;
const LINK_A = "a".repeat(40);
const LINK_B = "b".repeat(40);
export interface MergeRepoOptions {
  base?: Record<string, string | Buffer>;
  gitlink?: string;
  pr?:
    | Record<string, string | Buffer>
    | ((ctx: {
        git: (...a: string[]) => string;
        put: (files: Record<string, string | Buffer>, msg: string) => void;
        work: string;
      }) => void);
  main?: Record<string, string | Buffer>;
}
export interface MergeRepoContext {
  work: string;
  env: NodeJS.ProcessEnv;
  git: (...a: string[]) => string;
  approved: string;
  head: string;
}
function mergeRepo(
  onFeature?: (ctx: {
    put: (files: Record<string, string | Buffer>, msg: string) => void;
    git: (...a: string[]) => string;
    work: string;
    evil: (files: string | Record<string, string | Buffer>) => void;
  }) => void,
  {
    base = {},
    gitlink,
    pr = { "pr.txt": "one\ntwo\n" },
    main = { "d.txt": "d1\n" },
  }: MergeRepoOptions = {},
): MergeRepoContext {
  const dir = mkdtempSync(join(tmpdir(), "verify-merge-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: win ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const work = join(dir, "work");
  const git = (...a: string[]): string =>
    execFileSync("git", a, { cwd: work, env, encoding: "utf8" }).trim();
  const write = (files: Record<string, string | Buffer>): void => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, f)), { recursive: true });
      writeFileSync(join(work, f), text);
      git("add", f);
    }
  };
  const put = (files: Record<string, string | Buffer>, msg: string): void => {
    write(files);
    git("commit", "-q", "-m", msg);
  };
  const link = (sha: string): string =>
    git("update-index", "--add", "--cacheinfo", `160000,${sha},mod`);
  execFileSync(
    "git",
    ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")],
    { env },
  );
  execFileSync("git", ["clone", "-q", join(dir, "origin.git"), work], {
    env,
    stdio: "ignore",
  });
  git("checkout", "-q", "-b", "main");
  write({ "a.txt": "a0\n", "sub/s.txt": "s0\n", ...base });
  if (gitlink) link(gitlink);
  git("commit", "-q", "-m", "base");
  git("push", "-q", "-u", "origin", "main");
  git("remote", "set-head", "origin", "main");
  git("checkout", "-q", "-b", "feature");
  if (typeof pr === "function") pr({ git, put, work });
  else put(pr, "the PR");
  const approved = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  put(main, "main moves on");
  git("push", "-q", "origin", "main");
  git("checkout", "-q", "feature");
  git("fetch", "-q", "origin");
  // evil(files): a merge of origin/main that also writes these files (or swaps the gitlink when files is a sha).
  const evil = (files: string | Record<string, string | Buffer>): void => {
    git("merge", "-q", "--no-commit", "origin/main");
    if (typeof files === "string") link(files);
    else write(files);
    git("commit", "-q", "-m", "Merge origin/main");
  };
  onFeature?.({ put, git, work, evil });
  return { work, env, git, approved, head: git("rev-parse", "HEAD") };
}

// Two blocks with the same body: the PR adds `  allow` to the deploy block.
const ci = (build: string, deploy: string): string =>
  `job: build\n${build}\njob: deploy\n${deploy}\n`;
const block = "a\nb\nc\nd\ne\nf";
const allowed = "a\nb\nc\n  allow\nd\ne\nf";

export function verifyMergeTests(kind: string): void {
  const verify = (
    r: MergeRepoContext,
    args: string[],
    cwd = r.work,
    env = r.env,
  ): Promise<ExecResult> => {
    const [exe, argv] = runner(kind, "verify-merge-only", args);
    return exec(exe, argv, { cwd, env });
  };
  const refused = async (
    r: MergeRepoContext,
    pattern: RegExp,
    cwd?: string,
    env?: NodeJS.ProcessEnv,
  ): Promise<void> => {
    const res = await verify(r, [r.approved, r.head], cwd, env);
    assert.equal(res.code, 1, res.out + res.err);
    assert.match(res.err, pattern);
    assert.doesNotMatch(res.out, /Landing note/);
  };
  const differs = /differs from the merge git makes/;

  void test(`${kind} verify-merge-only: proves a pure base merge and prints the landing note`, async () => {
    const r = mergeRepo(({ git }) =>
      git("merge", "-q", "--no-edit", "origin/main"),
    );
    const res = await verify(r, [r.approved, r.head]);
    assert.equal(res.code, 0, res.err + res.out);
    assert.match(
      res.out,
      new RegExp(
        `Landing note: approved head ${r.approved}; merging head ${r.head}`,
      ),
    );
    assert.match(
      res.out,
      /is a pure merge of origin\/main at [0-9a-f]{40}: .*git merge-tree --write-tree/,
    );
  });

  void test(`${kind} verify-merge-only: proves a pure merge run from a subdirectory, the base named`, async () => {
    const r = mergeRepo(({ git }) =>
      git("merge", "-q", "--no-edit", "origin/main"),
    );
    const res = await verify(
      r,
      [r.approved, r.head, "main"],
      join(r.work, "sub"),
    );
    assert.equal(res.code, 0, res.err + res.out);
  });

  void test(`${kind} verify-merge-only: no commits since the approval`, async () => {
    const r = mergeRepo();
    const res = await verify(r, [r.approved, r.approved]);
    assert.equal(res.code, 0, res.err + res.out);
    assert.match(res.out, /no commits since approval/);
    assert.match(res.out, /Landing note: approved head/);
  });

  void test(`${kind} verify-merge-only: refuses a plain commit after the approval`, async () => {
    await refused(
      mergeRepo(({ put }) => {
        put({ "e.txt": "e1\n" }, "one more");
      }),
      /not a two-parent merge whose first parent is the approved head/,
    );
  });

  void test(`${kind} verify-merge-only: refuses a merge whose first parent is another commit with the approved tree`, async () => {
    await refused(
      mergeRepo(({ git }) => {
        git("commit", "-q", "--allow-empty", "-m", "unreviewed");
        git("merge", "-q", "--no-edit", "origin/main");
      }),
      /first parent is the approved head/,
    );
  });

  void test(`${kind} verify-merge-only: refuses a merge that also edits a PR file`, async () => {
    await refused(
      mergeRepo(({ evil }) => {
        evil({ "pr.txt": "one\nTWO\n" });
      }),
      differs,
    );
  });

  void test(`${kind} verify-merge-only: refuses a whitespace-only edit slipped into the merge`, async () => {
    await refused(
      mergeRepo(({ evil }) => {
        evil({ "pr.txt": "one  \ntwo\n" });
      }),
      differs,
    );
  });

  void test(`${kind} verify-merge-only: refuses a merge that moves the PR's hunk to an identical block`, async () => {
    const opts = {
      base: { "ci.txt": ci(block, block) },
      pr: { "ci.txt": ci(block, allowed) },
    };
    await refused(
      mergeRepo(({ evil }) => {
        evil({ "ci.txt": ci(allowed, block) });
      }, opts),
      differs,
    );
  });

  void test(`${kind} verify-merge-only: refuses a binary edit and a rename slipped into the merge`, async () => {
    const opts = {
      pr: { "pr.txt": "one\ntwo\n", "bin.dat": Buffer.from([0, 1, 2, 0, 255]) },
    };
    await refused(
      mergeRepo(({ evil }) => {
        evil({ "bin.dat": Buffer.from([0, 1, 3, 0, 255]) });
      }, opts),
      differs,
    );
    await refused(
      mergeRepo(({ git }) => {
        git("merge", "-q", "--no-commit", "origin/main");
        git("mv", "pr.txt", "pr2.txt");
        git("commit", "-q", "-m", "Merge origin/main");
      }),
      differs,
    );
  });

  void test(`${kind} verify-merge-only: refuses a merge that needed a conflict resolution`, async () => {
    const opts = { pr: { "a.txt": "pr\n" }, main: { "a.txt": "main\n" } };
    await refused(
      mergeRepo(({ git, work }) => {
        try {
          git("merge", "-q", "--no-edit", "origin/main");
        } catch {
          /* the conflict is the point */
        }
        writeFileSync(join(work, "a.txt"), "pr\n");
        git("add", "a.txt");
        git("commit", "-q", "--no-edit");
      }, opts),
      /cannot redo the merge/,
    );
  });

  void test(`${kind} verify-merge-only: refuses a merge of a branch that is not on origin/main`, async () => {
    await refused(
      mergeRepo(({ git, put }) => {
        git("checkout", "-q", "-b", "side", "origin/main");
        put({ "side.txt": "s1\n" }, "unreviewed");
        git("checkout", "-q", "feature");
        git("merge", "-q", "--no-edit", "side");
      }),
      /not on origin\/main/,
    );
  });

  // Repo config the script does not control must not hide a change: each case is an evil merge with that config set.
  void test(`${kind} verify-merge-only: diff.context=0 does not hide a moved hunk`, async () => {
    const opts = {
      base: { "ci.txt": ci(block, block) },
      pr: { "ci.txt": ci(block, allowed) },
    };
    await refused(
      mergeRepo(({ git, evil }) => {
        git("config", "diff.context", "0");
        evil({ "ci.txt": ci(allowed, block) });
      }, opts),
      differs,
    );
  });

  void test(`${kind} verify-merge-only: diff.relative from a subdirectory does not hide a change outside it`, async () => {
    const r = mergeRepo(({ git, evil }) => {
      git("config", "diff.relative", "true");
      evil({ "a.txt": "evil\n" });
    });
    await refused(r, differs, join(r.work, "sub"));
  });

  for (const [name, setupFn] of [
    [
      "diff.submodule=log",
      (git: (...a: string[]) => string) =>
        git("config", "diff.submodule", "log"),
    ],
    [
      "diff.ignoreSubmodules=all",
      (git: (...a: string[]) => string) =>
        git("config", "diff.ignoreSubmodules", "all"),
    ],
    [
      "submodule.mod.ignore=all",
      (git: (...a: string[]) => string) =>
        git("config", "submodule.mod.ignore", "all"),
    ],
  ] as const) {
    void test(`${kind} verify-merge-only: ${name} does not hide a submodule pointer swap`, async () => {
      const opts = { base: { ".gitmodules": gitmodules() }, gitlink: LINK_A };
      await refused(
        mergeRepo(({ git, evil }) => {
          setupFn(git);
          evil(LINK_B);
        }, opts),
        differs,
      );
    });
  }

  void test(`${kind} verify-merge-only: ignore = all in .gitmodules does not hide a submodule pointer swap`, async () => {
    const opts = {
      base: { ".gitmodules": gitmodules("\tignore = all\n") },
      gitlink: LINK_A,
    };
    await refused(
      mergeRepo(({ evil }) => {
        evil(LINK_B);
      }, opts),
      differs,
    );
  });

  void test(`${kind} verify-merge-only: takes only full SHAs and the default branch`, async () => {
    const r = mergeRepo(({ git }) =>
      git("merge", "-q", "--no-edit", "origin/main"),
    );
    for (const args of [
      [],
      ["-h"],
      [r.approved],
      ["-x", r.head],
      [r.approved, "-x"],
      ["feature", "feature"],
      ["HEAD", "HEAD"],
      [r.approved.slice(0, 12), r.head],
      [r.approved.toUpperCase(), r.head],
      [r.approved, r.head, "main", "x"],
    ]) {
      assert.equal((await verify(r, args)).code, 2, args.join(" "));
    }
    const other = await verify(r, [r.approved, r.head, "other"]);
    assert.equal(other.code, 1);
    assert.match(other.err, /must be origin's default branch \(main\)/);
    const inject = await verify(r, [
      r.approved,
      r.head,
      "--upload-pack=touch X;false",
    ]);
    assert.equal(inject.code, 1);
    assert.equal(existsSync(join(r.work, "X")), false);
    const missing = await verify(r, ["c".repeat(40), r.head]);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /is not a commit here/);
  });

  void test(`${kind} verify-merge-only: refuses without origin/HEAD`, async () => {
    const r = mergeRepo(({ git }) => {
      git("merge", "-q", "--no-edit", "origin/main");
      git("remote", "set-head", "origin", "-d");
    });
    await refused(r, /origin\/HEAD is not set/);
  });

  void test(`${kind} verify-merge-only: refuses an origin/HEAD that names an invalid branch`, async () => {
    const r = mergeRepo(({ git }) => {
      git("merge", "-q", "--no-edit", "origin/main");
      git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/-x");
    });
    await refused(r, /origin\/HEAD names an invalid branch/);
  });

  void test(`${kind} verify-merge-only: refuses a new SHA that is not a commit`, async () => {
    const r = mergeRepo(({ git }) =>
      git("merge", "-q", "--no-edit", "origin/main"),
    );
    const blob = r.git("rev-parse", "HEAD:pr.txt");
    const res = await verify(r, [r.approved, blob]);
    assert.equal(res.code, 1, res.out);
    assert.match(res.err, new RegExp(`${blob} is not a commit here`));
  });

  void test(`${kind} verify-merge-only: fetches the base before checking the merged commit, with hooks off`, async () => {
    // origin/main moves on after the local fetch; the merge takes it, then the local origin/main is set back.
    const r = mergeRepo(({ git, put }) => {
      const before = git("rev-parse", "origin/main");
      git("checkout", "-q", "-b", "tmp", "origin/main");
      put({ "f.txt": "f1\n" }, "main moves again");
      git("push", "-q", "origin", "tmp:main");
      git("checkout", "-q", "feature");
      git("merge", "-q", "--no-edit", "tmp");
      git("update-ref", "refs/remotes/origin/main", before);
    });
    const marker = join(r.work, "hook-ran");
    writeFileSync(
      join(r.work, ".git", "hooks", "reference-transaction"),
      `#!/bin/sh\necho ran > "${marker.replace(/\\/g, "/")}"\n`,
    );
    chmodSync(join(r.work, ".git", "hooks", "reference-transaction"), 0o755);
    const res = await verify(r, [r.approved, r.head]);
    assert.equal(res.code, 0, res.err + res.out);
    assert.equal(existsSync(marker), false, "a hook ran during the verify");
  });

  // Conflicting merge: the PR and main both change a.txt. Each case makes the merge resolve on the verifier's side.
  const conflict: MergeRepoOptions = {
    pr: { "a.txt": "pr\n" },
    main: { "a.txt": "main\n" },
  };
  const mergeWith = (
    git: (...a: string[]) => string,
    ...cfg: string[]
  ): string => git(...cfg, "merge", "-q", "--no-edit", "origin/main");

  void test(`${kind} verify-merge-only: attributes from the checkout do not resolve a conflict`, async () => {
    await refused(
      mergeRepo(({ git, work }) => {
        writeFileSync(join(work, ".gitattributes"), "a.txt merge=union\n");
        mergeWith(git);
      }, conflict),
      /cannot redo the merge/,
    );
  });

  void test(`${kind} verify-merge-only: refuses attributes in .git/info/attributes`, async () => {
    await refused(
      mergeRepo(({ git, work }) => {
        writeFileSync(
          join(work, ".git", "info", "attributes"),
          "# local\na.txt merge=union\n",
        );
        mergeWith(git);
      }, conflict),
      /info\/attributes sets attributes the merge would use/,
    );
  });

  void test(`${kind} verify-merge-only: refuses a merge driver in the repo config, without running it`, async () => {
    const opts = {
      ...conflict,
      base: { ".gitattributes": "a.txt merge=mine\n" },
    };
    let marker = "";
    const r = mergeRepo(({ git, work }) => {
      marker = join(work, "driver-ran").replace(/\\/g, "/");
      git("config", "merge.mine.driver", "true");
      mergeWith(git);
      git("config", "merge.mine.driver", `echo ran > "${marker}"; true`);
    }, opts);
    await refused(r, /a merge driver is configured/);
    assert.equal(existsSync(marker), false, "the driver ran during the verify");
  });

  void test(`${kind} verify-merge-only: core.attributesFile in the repo config does not resolve a conflict`, async () => {
    await refused(
      mergeRepo(({ git, work }) => {
        const file = join(work, "..", "attributes");
        writeFileSync(file, "a.txt merge=union\n");
        git("config", "core.attributesFile", file);
        mergeWith(git);
      }, conflict),
      /cannot redo the merge/,
    );
  });

  void test(`${kind} verify-merge-only: refuses a shallow clone`, async () => {
    const r = mergeRepo(({ git, work }) => {
      git("merge", "-q", "--no-edit", "origin/main");
      writeFileSync(
        join(work, ".git", "shallow"),
        git("rev-parse", "HEAD~1") + "\n",
      );
    });
    await refused(r, /shallow clone: deepen it/);
  });

  // A git on PATH that refuses --attr-source, or merge-tree, the way git before 2.40, or 2.38, does.
  const oldGit = (mode: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "old-git-"));
    const real = join(
      execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
      win ? "git.exe" : "git",
    );
    writeFileSync(
      join(dir, "shim.mjs"),
      `import { spawnSync } from 'node:child_process'
const argv = process.argv.slice(2)
if (${JSON.stringify(mode)} === 'attr' ? argv.some((a) => a.startsWith('--attr-source')) : argv.includes('merge-tree')) {
  process.stderr.write('unknown option\\n'); process.exit(129)
}
process.exit(spawnSync(${JSON.stringify(real)}, argv, { stdio: 'inherit' }).status ?? 1)
`,
    );
    writeFileSync(
      join(dir, "git"),
      '#!/bin/sh\nexec node "$(dirname "$0")/shim.mjs" "$@"\n',
    );
    chmodSync(join(dir, "git"), 0o755);
    // pwsh finds git.ps1 before the real git later on PATH; a .cmd shim would let cmd.exe eat the ^ in rev^{tree}.
    const refuse =
      mode === "attr"
        ? "$args | Where-Object { $_ -like '--attr-source*' }"
        : "$args -contains 'merge-tree'";
    writeFileSync(
      join(dir, "git.ps1"),
      `if (${refuse}) { [Console]::Error.WriteLine('unknown option'); exit 129 }\r\n& '${real}' @args\r\nexit $LASTEXITCODE\r\n`,
    );
    return dir;
  };
  for (const mode of ["attr", "merge-tree"] as const) {
    void test(`${kind} verify-merge-only: an old git (${mode}) is named as the reason`, async () => {
      const r = mergeRepo(({ git }) =>
        git("merge", "-q", "--no-edit", "origin/main"),
      );
      await refused(r, /needs git 2\.40 or newer/, r.work, {
        ...r.env,
        PATH: oldGit(mode) + delimiter + (r.env.PATH ?? ""),
      });
    });
  }

  // A rename-heavy pure merge: the PR moves x.txt and y.txt with an edit each, main edits x.txt.
  const renames = {
    base: {
      "x.txt":
        Array.from({ length: 20 }, (_, i) => `x ${String(i)}`).join("\n") +
        "\n",
      "y.txt":
        Array.from({ length: 20 }, (_, i) => `y ${String(i)}`).join("\n") +
        "\n",
    },
    main: {
      "x.txt":
        Array.from({ length: 20 }, (_, i) =>
          i === 10 ? "x TEN" : `x ${String(i)}`,
        ).join("\n") + "\n",
    },
  };
  const renamed = ({
    git,
    work,
  }: {
    git: (...a: string[]) => string;
    work: string;
  }): void => {
    for (const f of ["x", "y"]) {
      git("mv", `${f}.txt`, `${f}.moved`);
      writeFileSync(
        join(work, `${f}.moved`),
        "top\n" + readFileSync(join(work, `${f}.moved`), "utf8"),
      );
      git("add", `${f}.moved`);
    }
    git("commit", "-q", "-m", "move x and y");
  };
  const renameRepo = () =>
    mergeRepo(({ git }) => mergeWith(git), { ...renames, pr: renamed });
  const limit = (dir: string): string => {
    const f = join(dir, "limit.gitconfig");
    writeFileSync(f, "[merge]\n\trenameLimit = 1\n");
    return f;
  };

  void test(`${kind} verify-merge-only: a global merge.renameLimit does not refuse a pure merge across renames`, async () => {
    const r = renameRepo();
    const res = await verify(r, [r.approved, r.head], r.work, {
      ...r.env,
      GIT_CONFIG_GLOBAL: limit(join(r.work, "..")),
    });
    assert.equal(res.code, 0, res.err + res.out);
  });

  void test(`${kind} verify-merge-only: a system merge.renameLimit does not refuse a pure merge across renames`, async () => {
    const r = renameRepo();
    const env: NodeJS.ProcessEnv = {
      ...r.env,
      GIT_CONFIG_SYSTEM: limit(join(r.work, "..")),
    };
    delete env.GIT_CONFIG_NOSYSTEM;
    const res = await verify(r, [r.approved, r.head], r.work, env);
    assert.equal(res.code, 0, res.err + res.out);
  });

  void test(`${kind} verify-merge-only: merge.renames=false in the repo config does not refuse a pure merge across renames`, async () => {
    const r = renameRepo();
    r.git("config", "merge.renames", "false");
    const res = await verify(r, [r.approved, r.head]);
    assert.equal(res.code, 0, res.err + res.out);
  });

  void test(`${kind} verify-merge-only: merge.directoryRenames=true in the repo config does not move a base file unreviewed`, async () => {
    // The PR renames d/ to e/; main adds d/new.txt; a merge made with directory renames moves it to e/new.txt.
    const opts = {
      base: { "d/x.txt": "1\n", "d/y.txt": "2\n" },
      main: { "d/new.txt": "3\n" },
    };
    const pr = ({ git }: { git: (...a: string[]) => string }): void => {
      git("mv", "d", "e");
      git("commit", "-q", "-m", "move d");
    };
    await refused(
      mergeRepo(
        ({ git }) => {
          git("config", "merge.directoryRenames", "true");
          mergeWith(git);
        },
        { ...opts, pr },
      ),
      /cannot redo the merge/,
    );
  });

  void test(`${kind} verify-merge-only: merge.renormalize=true in the repo config does not resolve a conflict`, async () => {
    // The PR adds `f.txt text` and renormalizes CRLF to LF; main edits a line keeping CRLF.
    const opts = {
      base: { "f.txt": "a\r\nb\r\nc\r\n" },
      pr: { ".gitattributes": "f.txt text\n", "f.txt": "a\nb\nc\n" },
      main: { "f.txt": "a\r\nb\r\nC\r\n" },
    };
    await refused(
      mergeRepo(({ git }) => {
        git("config", "merge.renormalize", "true");
        mergeWith(git);
      }, opts),
      /cannot redo the merge/,
    );
  });
}
