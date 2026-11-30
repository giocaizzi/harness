export class FakeClock {
    time = Date.parse("2026-01-01T00:00:00Z");
    timers = [];
    now() {
        return this.time;
    }
    sleep(ms, signal) {
        return new Promise((resolve) => {
            const timer = { at: this.time + ms, wake: resolve };
            this.timers.push(timer);
            signal?.addEventListener("abort", () => {
                this.timers = this.timers.filter((t) => t !== timer);
                resolve();
            }, { once: true });
        });
    }
    /** Moves time to the earliest timer and wakes it; false when none is pending. */
    advance() {
        this.timers.sort((a, b) => a.at - b.at);
        const next = this.timers.shift();
        if (!next)
            return false;
        this.time = Math.max(this.time, next.at);
        next.wake();
        return true;
    }
}
const settle = async () => {
    for (let i = 0; i < 20; i++) {
        await new Promise((r) => {
            setImmediate(r);
        });
    }
};
/** Awaits `work`, moving the fake clock forward whenever everything is waiting on it. */
export async function drive(clock, work) {
    const state = { done: false };
    const isDone = () => state.done;
    const end = () => {
        state.done = true;
    };
    void work.then(end, end);
    for (let i = 0; i < 100_000; i++) {
        await settle();
        if (isDone())
            return work;
        if (!clock.advance()) {
            await settle();
            if (isDone())
                return work;
            throw new Error("the watch is stuck: nothing is waiting on the clock");
        }
    }
    throw new Error("the watch never ended");
}
export class FakeGh {
    clock;
    route;
    calls = [];
    constructor(clock, route) {
        this.clock = clock;
        this.route = route;
    }
    async run(args, killAt, signal) {
        this.calls.push({ at: this.clock.now(), args: [...args] });
        const reply = this.route([...args], this.calls.length);
        if (reply.hang) {
            await this.clock.sleep(killAt - this.clock.now(), signal);
            return { kind: "hung" };
        }
        if (reply.delay)
            await this.clock.sleep(reply.delay);
        return {
            kind: "done",
            code: reply.code ?? 0,
            stdout: reply.stdout ?? "",
            stderr: reply.stderr ?? "",
        };
    }
    stopAll() {
        return Promise.resolve();
    }
    /** The calls whose joined arguments contain `part`. */
    matching(part) {
        return this.calls
            .map((c) => c.args.join(" "))
            .filter((c) => c.includes(part));
    }
}
export class FakeLogs {
    saved = [];
    save(runId, jobId, text) {
        this.saved.push({ runId, jobId, text });
        return Promise.resolve({
            path: `/state/logs/${String(runId)}-${String(jobId)}.log`,
        });
    }
}
/** The Actions API of repo acme/app, answering from `runs` as the test left them. */
export class FakeActions {
    runs = [];
    /** Stderr answers handed out, one per runs poll, before the runs themselves. */
    errors = [];
    remaining = 5000;
    /** The host `gh repo view` reports. */
    host = "github.com";
    logs = new Map();
    suites = [];
    /** Called before each runs poll with its number (1-based): the test moves the runs along here. */
    onPoll = () => undefined;
    polls = 0;
    /** The runs poll with this number never returns. */
    hangOnPoll;
    route = (args) => {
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
        if (jobs?.[1])
            return this.jobsPage(Number(jobs[1]), Number(jobs[2]));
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
    runsReply(path) {
        this.polls++;
        this.onPoll(this.polls);
        if (this.polls === this.hangOnPoll)
            return { hang: true };
        const error = this.errors.shift();
        if (error !== undefined)
            return { code: 1, stderr: error };
        const single = /actions\/runs\/(\d+)$/.exec(path);
        const body = single?.[1]
            ? this.runJson(this.runs.find((r) => r.id === Number(single[1])))
            : { workflow_runs: this.runs.map((r) => this.runJson(r)) };
        return {
            stdout: `HTTP/2.0 200 OK\r\nX-RateLimit-Remaining: ${String(this.remaining)}\r\n\r\n${JSON.stringify(body)}`,
        };
    }
    runJson(r) {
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
    jobCalls = [];
    jobsPage(runId, page) {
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
                    completed_at: j.status === "completed" ? "2026-01-01T00:02:03Z" : null,
                })),
            }),
        };
    }
}
export function harness(route, head) {
    const clock = new FakeClock();
    const out = [];
    const err = [];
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
