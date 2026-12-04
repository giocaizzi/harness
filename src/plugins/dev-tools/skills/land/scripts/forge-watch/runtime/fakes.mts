// Hand-written fakes for the runtime tests: a clock that only moves when the test drives it, a scripted gh, and
// a fake of the Actions API behind it. Nothing here waits for real time.
import type { Clock, Deps, Gh, GhResult, LogSink, SavedLog } from "./ports.mjs";

export class FakeClock implements Clock {
  private time = Date.parse("2026-01-01T00:00:00Z");
  private timers: { at: number; wake: () => void }[] = [];

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const timer = { at: this.time + ms, wake: resolve };
      this.timers.push(timer);
      signal?.addEventListener(
        "abort",
        () => {
          this.timers = this.timers.filter((t) => t !== timer);
          resolve();
        },
        { once: true },
      );
    });
  }

  /** Moves time to the earliest timer and wakes it; false when none is pending. */
  advance(): boolean {
    this.timers.sort((a, b) => a.at - b.at);
    const next = this.timers.shift();
    if (!next) return false;
    this.time = Math.max(this.time, next.at);
    next.wake();
    return true;
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((r) => {
      setImmediate(r);
    });
  }
};

/** Awaits `work`, moving the fake clock forward whenever everything is waiting on it. */
export async function drive<T>(clock: FakeClock, work: Promise<T>): Promise<T> {
  const state = { done: false };
  const isDone = (): boolean => state.done;
  const end = (): void => {
    state.done = true;
  };
  void work.then(end, end);
  for (let i = 0; i < 100_000; i++) {
    await settle();
    if (isDone()) return work;
    if (!clock.advance()) {
      await settle();
      if (isDone()) return work;
      throw new Error("the watch is stuck: nothing is waiting on the clock");
    }
  }
  throw new Error("the watch never ended");
}

export interface Reply {
  code?: number;
  stdout?: string;
  stderr?: string;
  /** Milliseconds of fake time the call takes. */
  delay?: number;
  /** The call never returns on its own: it comes back `hung` at its kill time. */
  hang?: boolean;
}

export class FakeGh implements Gh {
  readonly calls: { at: number; args: string[] }[] = [];

  constructor(
    private readonly clock: FakeClock,
    private readonly route: (args: string[], n: number) => Reply,
  ) {}

  async run(
    args: readonly string[],
    killAt: number,
    signal?: AbortSignal,
  ): Promise<GhResult> {
    this.calls.push({ at: this.clock.now(), args: [...args] });
    const reply = this.route([...args], this.calls.length);
    if (reply.hang) {
      await this.clock.sleep(killAt - this.clock.now(), signal);
      return { kind: "hung" };
    }
    if (reply.delay) await this.clock.sleep(reply.delay);
    return {
      kind: "done",
      code: reply.code ?? 0,
      stdout: reply.stdout ?? "",
      stderr: reply.stderr ?? "",
    };
  }

  stopAll(): Promise<void> {
    return Promise.resolve();
  }

  /** The calls whose joined arguments contain `part`. */
  matching(part: string): string[] {
    return this.calls
      .map((c) => c.args.join(" "))
      .filter((c) => c.includes(part));
  }
}

export class FakeLogs implements LogSink {
  readonly saved: { runId: number; jobId: number; text: string }[] = [];

  save(runId: number, jobId: number, text: string): Promise<SavedLog> {
    this.saved.push({ runId, jobId, text });
    return Promise.resolve({
      path: `/state/logs/${String(runId)}-${String(jobId)}.log`,
    });
  }
}

export interface FakeJob {
  id: number;
  name: string;
  status: string;
  conclusion?: string;
  steps?: {
    number: number;
    name: string;
    status: string;
    conclusion?: string;
  }[];
}

export interface FakeRun {
  id: number;
  name: string;
  status: string;
  conclusion?: string;
  jobs: FakeJob[];
  /** Fields of the REST run sent as they are when set (`workflow_id`, `event`, `created_at`). */
  rest?: Record<string, unknown>;
}

/** The Actions API of repo acme/app, answering from `runs` as the test left them. */
export class FakeActions {
  runs: FakeRun[] = [];
  /** Stderr answers handed out, one per runs poll, before the runs themselves. */
  errors: string[] = [];
  remaining = 5000;
  /** The host `gh repo view` reports. */
  host = "github.com";
  logs = new Map<number, string>();
  suites: { app: { slug: string } }[] = [];
  /** Called before each runs poll with its number (1-based): the test moves the runs along here. */
  onPoll: (n: number) => void = () => undefined;
  polls = 0;
  /** The runs poll with this number never returns. */
  hangOnPoll: number | undefined;

  route = (args: string[]): Reply => {
    const path = args.at(-1) ?? "";
    if (args[0] === "repo") {
      return {
        stdout: JSON.stringify({
          nameWithOwner: "acme/app",
          url: `https://${this.host}/acme/app`,
        }),
      };
    }
    const logs = /actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (logs?.[1]) {
      const text = this.logs.get(Number(logs[1]));
      return text === undefined
        ? { code: 1, stderr: "HTTP 404" }
        : { stdout: text };
    }
    const jobs = /actions\/runs\/(\d+)\/jobs\?.*page=(\d+)/.exec(path);
    if (jobs?.[1]) return this.jobsPage(Number(jobs[1]), Number(jobs[2]));
    if (path.includes("/check-suites")) {
      return { stdout: JSON.stringify({ check_suites: this.suites }) };
    }
    const commit = /\/commits\/(.+)$/.exec(path);
    if (commit?.[1]) {
      return {
        stdout: JSON.stringify({ sha: `${"c".repeat(33)}0123456` }),
      };
    }
    return this.runsReply(path);
  };

  private runsReply(path: string): Reply {
    this.polls++;
    this.onPoll(this.polls);
    if (this.polls === this.hangOnPoll) return { hang: true };
    const error = this.errors.shift();
    if (error !== undefined) return { code: 1, stderr: error };
    const single = /actions\/runs\/(\d+)$/.exec(path);
    const body = single?.[1]
      ? this.runJson(this.runs.find((r) => r.id === Number(single[1])))
      : { workflow_runs: this.runs.map((r) => this.runJson(r)) };
    return {
      stdout: `HTTP/2.0 200 OK\r\nX-RateLimit-Remaining: ${String(this.remaining)}\r\n\r\n${JSON.stringify(body)}`,
    };
  }

  private runJson(r: FakeRun | undefined): object {
    return r
      ? {
          id: r.id,
          name: r.name,
          status: r.status,
          conclusion: r.conclusion ?? null,
          html_url: `https://github.com/acme/app/actions/runs/${String(r.id)}`,
          ...r.rest,
        }
      : {};
  }

  jobCalls: number[] = [];

  private jobsPage(runId: number, page: number): Reply {
    this.jobCalls.push(runId);
    const all = this.runs.find((r) => r.id === runId)?.jobs ?? [];
    const slice = all.slice((page - 1) * 100, page * 100);
    return {
      stdout: JSON.stringify({
        total_count: all.length,
        jobs: slice.map((j) => ({
          ...j,
          conclusion: j.conclusion ?? null,
          started_at: "2026-01-01T00:00:00Z",
          completed_at:
            j.status === "completed" ? "2026-01-01T00:02:03Z" : null,
        })),
      }),
    };
  }
}

export interface Harness {
  clock: FakeClock;
  deps: Deps;
  out: string[];
  err: string[];
  logs: FakeLogs;
  gh: FakeGh;
}

export function harness(
  route: (args: string[], n: number) => Reply,
  head?: string,
): Harness {
  const clock = new FakeClock();
  const out: string[] = [];
  const err: string[] = [];
  const logs = new FakeLogs();
  const gh = new FakeGh(clock, route);
  return {
    clock,
    out,
    err,
    logs,
    gh,
    deps: {
      gh,
      clock,
      logs,
      git: { head: () => Promise.resolve(head) },
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      label: "forge-watch",
    },
  };
}
