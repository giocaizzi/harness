import assert from "node:assert/strict";
import { test } from "node:test";
import { deniedBy, evaluateCommand } from "./engine.mjs";
import { pollLoop } from "./features/poll-loop.mjs";
import { rules } from "./rules.mjs";
const fresh = () => ({ reminded: new Set() });
const calm = { load1: 2, freeGb: 100 };
const judge = (command, toggles = {}) => evaluateCommand({ command, state: fresh(), host: calm, rules, toggles });
void test("forge-wait: each wait by hand is denied and names forge-watch", () => {
    const cases = [
        ["gh pr checks 5 --watch", /--pr <n> --timeout <s>/],
        ["gh pr checks --watch --required 5", /--review <n>/],
        ["gh run watch 123", /--run <id\|url> --timeout <s>/],
        [
            "while true; do gh pr view 5 --json state; sleep 30; done",
            /--review <n>/,
        ],
        ["until gh pr checks 5; do sleep 20; done", /own `--timeout/],
        [
            "for i in 1 2 3; do gh api repos/o/r/actions/runs/1; sleep 5; done",
            /--run <id\|url>/,
        ],
        ["sleep 30 && gh pr view 5", /--commit/],
        ["gh run list --limit 1; sleep 1m; gh run view 1", /--commit/],
        ["gh api repos/o/r/commits/abc/status\nsleep 0.5h", /--commit/],
        ["gh event listen --resource https://x --event e.v1", /--timeout/],
        ["watch -n 30 gh pr checks 5", /--pr <n>/],
        ["watch gh run view 1", /--run <id\|url>/],
        ["while true; do gh pr status; sleep 30; done", /--review <n>/],
        ["until gh api graphql -f query=q; do sleep 30; done", /--commit/],
        ["gh pr status; sleep 1m", /--commit/],
        ["for pr in 1 2; do gh pr view $pr; sleep 1; done", /--commit/],
        [
            "timeout 5 gh event listen --event e.v1 && gh event listen --event e.v1",
            /--timeout/,
        ],
        [
            'until [ "$(gh pr view 5 --json state -q .state)" = MERGED ]; do sleep 5; done',
            /--review <n>/,
        ],
        [
            "while true; do for pr in 1 2; do gh pr view $pr; done; sleep 5; done",
            /--review <n>/,
        ],
        [
            'while true; do gh pr view 5 | grep -q "done" && break; sleep 5; done',
            /--review <n>/,
        ],
        ["bash -c 'while true; do gh pr view 5; sleep 5; done'", /--review <n>/],
        ["watch -n 30 'gh pr checks 5'", /--pr <n>/],
        ['watch "gh run view 1"', /--run <id\|url>/],
        [
            "foreach ($i in 1..10) { gh run view 1; Start-Sleep 5 }",
            /--run <id\|url>/,
        ],
        [
            "do { gh pr checks 5; Start-Sleep 5 } until ($LASTEXITCODE -eq 0)",
            /--pr <n>/,
        ],
        ["timeout 0 gh event listen --event e.v1", /--timeout/],
        ["timeout 0s gh event listen --event e.v1", /--timeout/],
        ["gh api graphql -f query='{ viewer { login } }'; sleep 1m", /--commit/],
    ];
    for (const [command, why] of cases) {
        const d = judge(command);
        assert.equal(d.action, "deny", command);
        assert.match(d.rule ?? "", /^forge-wait-/, command);
        assert.match(d.reason ?? "", why, command);
        assert.match(d.reason ?? "", /forge-watch/, command);
        assert.doesNotMatch(d.reason ?? "", /\$\{CLAUDE_PLUGIN_ROOT\}/, command);
        assert.match(d.reason ?? "", /dev-tools' land skill/, command);
    }
});
void test("forge-wait: reads, short sleeps and forge-watch itself pass", () => {
    for (const command of [
        "gh pr checks 5",
        "gh run view 1 --log-failed",
        "gh run list --limit 5",
        "sleep 2 && gh pr view 5",
        "sleep 9.5; gh pr view 5",
        "sleep 60",
        "node /p/forge-watch.mjs --pr 5 --timeout 600",
        "node /p/forge-watch.mjs --review 5",
        "gh event listen --resource u --event com.github.pull_request.review.submitted.v1 --timeout 30m",
        "while true; do sleep 30; date; done",
        "gh event subscription list",
        "gh event listen --help",
        "gh event listen -h",
        "gh run watch --help",
        "gh run watch -h",
        "gh pr checks --watch --help",
        "for f in a b; do echo $f; done && sleep 1 && gh pr view 5",
        "timeout 600 gh event listen --resource u --event com.github.pull_request.review.submitted.v1",
        "timeout -k 5 10m gh event listen --resource u --event e.v1",
        "gh event listen --resource u --event e.v1 2>&1 --timeout 30m",
        "gh event listen --resource u --timeout=30m --event e.v1",
        "gtimeout 600 gh event listen --resource u --event e.v1",
        "gh event listen --resource u --event e.v1 &>log --timeout 5",
        "gh event listen --resource u --event e.v1 >&2 --timeout 5",
        "gh api graphql -f query='mutation { x }'; sleep 1m",
        "for t in a b; do gh api graphql -f query='mutation { r(input:{id:\"x\"}) { id } }'; sleep 1; done",
        "foreach ($i in 1..10) { Write-Host $i; Start-Sleep 5 }",
        "while true; do echo done; sleep 5; done; gh pr view 5",
        "watch -n 30 date",
    ]) {
        const d = judge(command);
        assert.notEqual(d.action, "deny", command);
        assert.notEqual(d.action, "ask", command);
    }
});
void test("forge-wait: GUARD_RULES=-forge-wait lets the waits through, and python stays independent", () => {
    for (const command of [
        "gh pr checks 5 --watch",
        "gh run watch 1",
        "while true; do gh pr view 5; sleep 30; done",
        "sleep 30 && gh pr view 5",
        "gh event listen --event e.v1",
    ])
        assert.notEqual(judge(command, { "forge-wait": false }).action, "deny", command);
    assert.equal(judge("gh run watch 1", { python: false }).action, "deny", "python off does not switch forge-wait off");
});
void test("forge-listen: a PR-state listen reminds of forge-watch --pr, other events stay quiet", () => {
    const PR = "com.github.pull_request.state.changed.v1";
    const CS = "com.github.pull_request.check_suite.status.changed.v1";
    const HC = "com.github.pull_request.head.changed.v1";
    const MC = "com.github.pull_request.merge_conflict.v1";
    const remind = (e) => judge(`gh event listen --resource u ${e} --timeout 45`);
    for (const e of [
        `--event ${PR}`,
        `--event=${PR}`,
        `--event ${PR},${CS},${MC},${HC}`,
        `--event ${PR} --event ${CS}`,
    ]) {
        const d = remind(e);
        assert.equal(d.action, "allow", e);
        assert.equal(d.rule, "forge-listen", e);
        assert.match(d.context ?? "", /forge-watch --pr/, e);
    }
    for (const e of [
        "--event com.github.pull_request.review.submitted.v1",
        `--event ${PR},com.github.issues.opened.v1`,
        `--event ${PR} --event com.github.push.v1`,
        "",
    ])
        assert.notEqual(remind(e).rule, "forge-listen", e);
});
void test("forge-wait: a long command is scanned in linear time and, past the cap, is let through", () => {
    const loop = "while true; do gh pr view 5; sleep 5; done";
    const body = (bytes) => "echo x;".repeat(Math.ceil(bytes / 7));
    // Under the cap: a 60 KB command and a long loop body still find their poll, in well under a second.
    const long = `while true; do ${"echo x; ".repeat(7000)}gh pr view 5; sleep 5; done`;
    for (const command of [`${body(60_000)}${loop}`, long]) {
        const t = performance.now();
        assert.equal(pollLoop(command), true);
        assert.ok(performance.now() - t < 1000, "scan under 1 s");
        assert.equal(judge(command).action, "deny");
    }
    // Over the cap (64 KB): the predicate is false, so the command is allowed. The bound covers the whole engine
    // (its other rules cost about half a second here), so it is loose.
    const over = `${body(150_000)}${loop}`;
    const t = performance.now();
    assert.equal(pollLoop(over), false);
    const d = judge(over);
    const ms = performance.now() - t;
    assert.notEqual(d.action, "deny");
    assert.ok(ms < 3000, `150 KB took ${ms.toFixed(0)} ms`);
});
void test("forge-wait: command position, quoted or wrapped words and payloads decide", () => {
    for (const command of [
        "while true; do echo gh pr view 5; sleep 5; done",
        "echo sleep 30 && gh pr view 5",
        "command -v gh; sleep 30",
        'echo "while true; do gh pr view 5; sleep 5; done"',
    ])
        assert.notEqual(judge(command).action, "deny", command);
    for (const command of [
        'while true; do "gh" pr view 5; sleep 5; done',
        'sleep 30 && "gh" pr view 5',
        "echo `while true; do gh pr view 5; sleep 5; done`",
        'pwsh -Command "while (`$true) { gh pr view 5; Start-Sleep 5 }"',
        "while sleep 5; do gh pr view 5; done",
        "until (gh pr checks 5 | grep -q pass); do sleep 5; done",
        "while true; do gh pr view 5; timeout 10 sleep 5; done",
    ])
        assert.equal(judge(command).action, "deny", command);
});
void test("forge-wait: assignment prefixes and gh's repo flag do not hide a poll", () => {
    for (const command of [
        "while true; do GH_REPO=o/r gh pr view 5; sleep 5; done",
        "until NO_COLOR=1 gh pr checks 5; do sleep 5; done",
        "sleep 30 && GH_REPO=o/r gh pr view 5",
        "A=1 B=2 bash -c 'while true; do gh pr view 5; sleep 5; done'",
        "while true; do gh pr view 5; LC_ALL=C sleep 5; done",
        "while true; do gh -R o/r pr view 5; sleep 5; done",
        "while true; do gh --repo o/r pr checks 5; sleep 5; done",
        "while true; do gh --repo=o/r pr view 5; sleep 5; done",
    ])
        assert.equal(judge(command).action, "deny", command);
    for (const command of [
        "GH_REPO=o/r gh pr view 5",
        "X=1 echo sleep 30; gh pr view 5",
    ])
        assert.notEqual(judge(command).action, "deny", command);
});
void test("forge-wait: heredoc bodies are text, a real poll around them is not", () => {
    for (const command of [
        "gh pr comment 5 --body \"$(cat <<'EOF'\nuntil gh pr checks 5; do sleep 5; done\nEOF\n)\"",
        "gh issue create --body-file - <<'EOF'\nsleep 30 && gh pr view 5\nEOF",
        "gh pr review 5 --comment -F - <<'EOF'\nwhile true; do gh pr view 5; sleep 5; done\nEOF",
        "cat > poll.sh <<-EOF\n\twhile true; do gh pr view 5; sleep 5; done\n\tEOF",
        "cat <<EOF\nunterminated\nsleep 30 && gh pr view 5",
    ])
        assert.notEqual(judge(command).action, "deny", command);
    for (const command of [
        "cat > x <<'EOF'\nwhile true; do gh pr view 5; sleep 5; done\nEOF\nwhile true; do gh pr view 5; sleep 5; done",
        "cat <<'EOF' | tee x\ntext\nEOF\nsleep 30 && gh pr view 5",
    ])
        assert.equal(judge(command).action, "deny", command);
});
void test("forge-wait: here-strings, shifts and comments are not heredocs", () => {
    const poll = "while true; do gh pr view 5; sleep 5; done";
    for (const head of [
        'read -r sha <<< "$(git rev-parse HEAD)"',
        "cat <<< hi",
        "cat <<<EOF",
        'grep -q x <<<"$out"',
        "n=$((1 << 4))",
        'echo "$((1 << 4))"',
        "(( x <<= 2 ))",
        "# fold a << b",
        "echo a # << b",
        "cat <<E'O'F\nbody\nEOF",
    ])
        assert.equal(judge(`${head}\n${poll}`).action, "deny", head);
    for (const head of ["echo a<<b", 'cat <<E"O"F\nbody']) {
        assert.notEqual(judge(`${head}\n${poll}`).action, "deny", head);
    }
    // A quoted << is no operator; an assignment value with a substitution does not hide the read.
    assert.equal(judge(`echo "<<EOF"\n${poll}`).action, "deny");
    for (const command of [
        'while true; do X="$(date)" gh pr view 5; sleep 5; done',
        'while true; do GH_TOKEN="$(gh auth token)" gh pr checks 5; sleep 5; done',
        'while true; do A="$(a)$(b)-x" B=2 gh pr view 5; sleep 5; done',
    ])
        assert.equal(judge(command).action, "deny", command);
});
// The forge-wait rule alone (the rest of the engine has its own cost on such input).
void test("forge-wait: many unterminated heredocs stay linear", () => {
    const time = (command) => {
        const t = performance.now();
        deniedBy(command, rules);
        return performance.now() - t;
    };
    const heredocs = "cat << x\n".repeat(7000);
    const plain = "cat x x\n".repeat(7000);
    assert.ok(heredocs.length < 64 * 1024);
    time(plain);
    const base = time(plain);
    const slow = time(heredocs);
    assert.ok(slow <= base * 1.5 + 200, `${String(slow)} ms vs ${String(base)} ms`);
});
// G65 (review #487 r6): each unclosed `((` rescans to the end of the command, so 60 KB takes 15-25 s.
void test("forge-wait: many unclosed arithmetic openers stay linear", () => {
    const time = (command) => {
        const t = performance.now();
        deniedBy(command, rules);
        return performance.now() - t;
    };
    const plain = "ab".repeat(8000);
    time(plain);
    const base = time(plain);
    for (const opener of ["((", "$(("]) {
        const slow = time(opener.repeat(16000 / opener.length));
        assert.ok(slow <= base * 1.5 + 200, `${opener}: ${String(slow)} ms vs ${String(base)} ms`);
    }
});
void test("forge-wait: a # that is no comment hides nothing, a real comment hides nothing either", () => {
    const poll = "while true; do gh pr view 5; sleep 5; done";
    for (const head of [
        "u=$(git remote get-url origin)#readme;",
        "echo `pwd`#x;",
        "echo {#,a};",
        "echo a\\\n#b;",
        "echo a#b;",
    ])
        assert.equal(judge(`${head} ${poll}`).action, "deny", head);
    for (const head of ["echo a # <<EOF", "# <<EOF", "echo a;# <<EOF", "(# x"])
        assert.equal(judge(`${head}\n${poll}`).action, "deny", head);
});
void test("gh event subscription delete asks", () => {
    const d = judge("gh event subscription delete 123");
    assert.equal(d.action, "ask");
    assert.equal(d.rule, "gh-event-sub-delete");
    assert.match(d.reason ?? "", /other sessions may be listening/);
});
