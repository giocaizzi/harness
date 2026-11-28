import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { evaluateCommand, pushScanFacts, prBatchFacts } from "./engine.mjs";
import { rules } from "./rules.mjs";
function defined(value) {
    if (value === undefined || value === null)
        throw new Error("Missing expected value");
    return value;
}
const fresh = () => ({ reminded: new Set() });
const calm = { load1: 2, freeGb: 100 };
const decide = (command, facts = {}) => evaluateCommand({ command, state: fresh(), host: calm, rules, ...facts });
const macEnv = { TMPDIR: "/var/folders/ab/xyz/T/" };
const outcome = (command, facts = {}) => {
    const d = evaluateCommand({
        command,
        state: fresh(),
        host: calm,
        readTool: true,
        rules,
        ...facts,
    });
    return d.remind
        ? `remind:${String(d.rule)}`
        : d.rule
            ? `${d.action}:${d.rule}`
            : d.action;
};
function tuple(...values) {
    return values;
}
// ---- Push scan
const SHIP_SKILLS = new Set([
    "github-pull-requests",
    "repo-standard",
    "ship",
    "land",
]);
const fakeScan = (world = {}, calls = []) => (argv) => {
    calls.push(argv);
    const line = argv.join(" ");
    if (argv[0] === "gitleaks") {
        if (world.gitleaks === "missing")
            return null;
        return JSON.stringify(argv.includes("--config") ? (world.config ?? []) : (world.leaks ?? []));
    }
    if (argv.includes("@{u}") && argv.includes("--abbrev-ref"))
        return world.upstream === false ? null : "origin/feat/x\n";
    if (argv.includes("rev-list"))
        return `${String(world.ahead?.[argv.slice(3).join(" ")] ?? 1)}\n`;
    if (line === "git rev-parse --show-toplevel")
        return "/r\n";
    if (argv[0] === "gh")
        return world.visibility === undefined ? "PUBLIC\n" : world.visibility;
    return null;
};
const leak = {
    RuleID: "aws-access-token",
    File: "app.env",
    StartLine: 3,
    Commit: "1234567890abcdef",
    Secret: "AKIAIOSFODNN7EXAMPLE",
    Match: "key = AKIAIOSFODNN7EXAMPLE",
};
// The range of every gitleaks run; each carries `--diff-merges=remerge`, which shows a merge commit's own changes.
const scanned = (calls) => calls
    .filter((c) => c[0] === "gitleaks")
    .map((c) => {
    const opts = c[c.indexOf("--log-opts") + 1] ?? "";
    assert.ok(opts.startsWith("--diff-merges=remerge "), opts);
    return opts.slice("--diff-merges=remerge ".length);
});
const verdict = async (command, world = {}, env = {}, calls = []) => decide(command, {
    loadedSkills: SHIP_SKILLS,
    pushScan: await pushScanFacts(command, rules, fakeScan(world, calls), env),
});
const fakeBatch = (world = {}, calls = []) => (argv) => {
    calls.push(argv);
    const line = argv.join(" ");
    if (line === "git branch --show-current")
        return `${world.branch ?? "feat/new"}\n`;
    if (line === "git symbolic-ref --short refs/remotes/origin/HEAD")
        return "origin/main\n";
    if (line === "git rev-parse --show-toplevel")
        return "/r\n";
    if (argv[1] === "merge-base" && argv[2] === "--is-ancestor") {
        const head = defined(argv[3]).replace("origin/", "");
        if (argv[4] === "HEAD")
            return world.below?.includes(head) ? "" : null;
        const into = defined(argv[4]).replace("origin/", "");
        return world.contains?.[into]?.includes(head) ? "" : null;
    }
    if (argv[1] === "merge-base")
        return "base\n";
    if (argv[1] === "diff") {
        const from = defined(argv[3]).split("..")[0] ?? "";
        return world.diffs?.[from] ?? world.changed ?? "src/a.ts\n";
    }
    if (argv[1] === "worktree")
        return world.trees ?? "worktree /r\nbranch refs/heads/feat/new\n";
    if (argv[0] === "gh")
        return world.fail ? null : JSON.stringify(world.prs ?? []);
    return null;
};
const pr = (number, head, ...paths) => ({
    number,
    headRefName: head,
    files: paths.map((path) => ({ path })),
});
const batch = async (command, world = {}, read = () => null, calls = []) => decide(command, {
    loadedSkills: SHIP_SKILLS,
    prBatch: await prBatchFacts(command, rules, fakeBatch(world, calls), {}, read),
});
void test("blast radius: previews are read-only commands", async () => {
    const { previewCommand } = await import("./engine.mjs");
    assert.deepEqual(previewCommand("reset", "git reset --hard HEAD~1"), [
        "git",
        "status",
        "--short",
    ]);
    assert.deepEqual(previewCommand("force", "git push --force"), [
        "git",
        "log",
        "--oneline",
        "-n",
        "10",
        "HEAD..@{u}",
    ]);
    assert.deepEqual(previewCommand("rm", "rm -rf dist build/out", rules), [
        "du",
        "-sh",
        "--",
        "dist",
        "build/out",
    ]);
    // G05: the preview follows cd, ~ and variables, and leaves the rest of the chain out.
    assert.deepEqual(previewCommand("rm", "cd sub && rm -rf build", rules), [
        "du",
        "-sh",
        "--",
        "sub/build",
    ]);
    assert.deepEqual(previewCommand("rm", "rm -rf a; curl x", rules), [
        "du",
        "-sh",
        "--",
        "a",
    ]);
    assert.deepEqual(previewCommand("rm", "D=/srv/x; rm -rf $D ~/y", rules, {
        HOME: "/Users/me",
    }), ["du", "-sh", "--", "/srv/x", "/Users/me/y"]);
    assert.equal(previewCommand("terraform", "terraform apply"), null);
});
void test("blast radius: rm paths with shell syntax get no preview", async () => {
    const { previewCommand } = await import("./engine.mjs");
    for (const c of [
        "rm -rf $HOME",
        'rm -rf "a b"',
        "rm -rf `pwd`",
        "rm -rf $(x)",
        "rm -rf ~/x",
        "ssh h 'rm -rf /srv/x'",
    ])
        assert.equal(previewCommand("rm", c, rules), null, c);
});
void test("blast radius: preview is appended and truncated", async () => {
    const { withPreview } = await import("./engine.mjs");
    assert.equal(withPreview("why", ""), "why");
    const out = withPreview("why", Array.from({ length: 15 }, (_, i) => `l${String(i)}`).join("\n"));
    assert.match(out, /Would affect:\nl0/);
    assert.match(out, /… 3 more$/);
});
void test("safe targets: temp dirs pass the risky guard", () => {
    for (const c of [
        "rm -rf /tmp/build",
        "rm -rf /private/tmp/a /tmp/b",
        "rm -rf /var/folders/ab/xyz/T/x",
        "rm -rf $TMPDIR/x",
        'rm -rf "${TMPDIR}"x 2>/dev/null',
        "rm -rf ${TMPDIR}/x 2>&1",
        "cd /tmp && rm -rf /tmp/x",
    ])
        assert.equal(decide(c, { env: macEnv }).action, c.includes('"') ? "ask" : "allow", c);
});
void test("unsafe targets: mixed, root, home, globs, variables and .. still ask", () => {
    for (const c of [
        "rm -rf /tmp/x build",
        "rm -rf /tmp/x /",
        "rm -rf /",
        "rm -rf ~",
        "rm -rf ~/tmp/x",
        "rm -rf /tmp",
        "rm -rf /tmp/",
        "rm -rf /tmp/*",
        "rm -rf /tmp/../etc",
        "rm -rf $TMPDIR",
        "rm -rf $HOME/x",
        "rm -rf /tmp/$(x)",
        "rm -rf /TMP/x",
        "rm -rf /tmp/x && rm -rf build",
        "find /tmp -exec rm -rf {} \;",
        "xargs rm -rf",
    ])
        assert.equal(decide(c, { env: macEnv }).action, "ask", c);
    assert.equal(decide("rm -rf $TMPDIR/x").action, "ask", "unset TMPDIR resolves to /x");
});
void test("a safe rm does not hide another risky command", () => {
    assert.equal(decide("rm -rf /tmp/x && git reset --hard").rule, "reset");
});
void test("safe targets: Windows temp paths", () => {
    const env = {
        TEMP: "C:\\Users\\GIO~1\\AppData\\Local\\Temp",
        TMP: "C:\\Users\\GIO~1\\AppData\\Local\\Temp",
    };
    for (const c of [
        "Remove-Item -Recurse -Force $env:TEMP\\build",
        "Remove-Item -Recurse -Force -Path $env:temp\\a",
        "Remove-Item C:\\Users\\gio\\AppData\\Local\\Temp\\x -Recurse",
        "rm -rf %TEMP%\\x",
        "rm -rf C:/Users/gio/AppData/Local/Temp/x",
    ])
        assert.equal(decide(c, { env }).action, "allow", c);
    for (const c of [
        "Remove-Item -Recurse $env:TEMP",
        "Remove-Item -Recurse $env:TEMP\\a,C:\\Windows",
        "Remove-Item -Recurse C:\\Users\\gio\\Documents",
        "Remove-Item -Recurse $env:USERPROFILE\\x",
        "Remove-Item -Recurse $env:TEMP\\..\\x",
    ])
        assert.equal(decide(c, { env }).action, "ask", c);
    assert.equal(decide("Remove-Item -Recurse $env:TEMP\\x").action, "ask", "unset TEMP");
});
void test("git worktree remove without --force is not risky", () => {
    assert.equal(decide("git worktree remove /r/x").action, "allow");
});
void test("every spelling of a recursive delete asks", () => {
    for (const c of [
        "\\rm -rf build",
        "command rm -rf build",
        "/bin/rm -rf build",
        "sudo rm -rf build",
        "echo build | xargs rm -rf",
        "Remove-Item -Recurse -Force build",
        "Remove-Item -r -fo build",
        "Remove-Item build -Recurse:$true",
        "Get-ChildItem x | Remove-Item -Rec",
        "ri -Recurse build",
        "rmdir /s /q build",
        "rd /S build",
        "del /s /q build",
    ])
        assert.equal(outcome(c), "ask:rm", c);
    for (const c of [
        'find . -name "*.log" -delete',
        "find . -type f -exec rm {} \\;",
        "find build -execdir /bin/rm -f {} +",
    ])
        assert.equal(outcome(c), "ask:find", c);
    assert.equal(outcome("find build -exec rm -r {} +"), "ask:rm");
    for (const c of [
        "Remove-Item build",
        "Remove-Item -ReadCount 1 x",
        "rmdir empty",
        "grep rd -r src",
        "find . -name x",
        "find . -exec grep rm {} +",
        "del x.txt",
    ])
        assert.equal(outcome(c), "allow", c);
});
void test("a find delete under a temp dir passes; a delete with no target never rides on a safe one", () => {
    for (const c of [
        'find /tmp/x -name "*.log" -delete',
        "find /tmp/x -exec rm -rf {} +",
    ])
        assert.equal(outcome(c), "allow", c);
    for (const c of [
        "find -delete",
        "find -L /tmp/x -delete",
        "echo / | xargs rm -rf && rm -rf /tmp/x",
        "find . -delete; rm -rf /tmp/x",
    ])
        assert.equal(outcome(c).startsWith("ask"), true, c);
});
void test("git commands that destroy uncommitted or unpushed work ask", () => {
    for (const [c, rule] of [
        tuple("git clean -fdx", "clean"),
        tuple("git clean -f", "clean"),
        tuple("git clean --force -d", "clean"),
        tuple("git clean -xdf", "clean"),
        tuple("git checkout -- .", "discard"),
        tuple("git checkout .", "discard"),
        tuple("git checkout HEAD -- src/", "discard"),
        tuple('git checkout -- "*.ts" :/', "discard"),
        tuple("git checkout -f main", "discard"),
        tuple("git switch --discard-changes main", "discard"),
        tuple("git switch -f main", "discard"),
        tuple("git restore .", "discard"),
        tuple("git restore --staged --worktree .", "discard"),
        tuple("git restore -W -S :/", "discard"),
        tuple("git restore --source=HEAD~1 src/", "discard"),
        tuple("git stash drop", "stash"),
        tuple("git stash drop stash@{1}", "stash"),
        tuple("git stash clear", "stash"),
        tuple("git push --mirror", "push-delete"),
        tuple("git push --prune origin", "push-delete"),
        tuple("git push origin --delete main", "push-delete"),
        tuple("git push -d origin master", "push-delete"),
        tuple("git push origin :main", "push-delete"),
        tuple("git push origin :refs/heads/master", "push-delete"),
        tuple("git push origin --delete feat/x", "push-delete"), // no stale fact
        tuple("git push origin :feat/x", "push-delete"),
        tuple("git push origin --delete refs/heads/feat/x", "push-delete"),
        tuple("git push --no-verify origin feat/x", "no-verify"),
        tuple("git push --no-verify --force-with-lease origin feat/x", "no-verify"),
        tuple("git rm -rf src", "git-rm"),
        tuple("git rm --force a.txt", "git-rm"),
    ])
        assert.equal(outcome(defined(c)), `ask:${rule}`, c);
    for (const c of [
        "git clean -n",
        "git clean -fdn",
        "git clean --dry-run -f",
        "git checkout main",
        "git checkout -b feat/x origin/main",
        "git checkout -",
        "git checkout -- src/a.ts",
        "git restore src/a.ts",
        "git restore --staged .",
        "git restore -S .",
        "git switch main",
        "git stash",
        "git stash pop",
        "git stash list",
        "git push origin main",
        "git push -u origin feat/x",
        "git rm -r --cached x",
        "git rm -r dir",
        "git rm -rf --cached dir",
        "git push origin x && git checkout main",
    ])
        assert.equal(outcome(c), "allow", c);
});
void test("git -C previews the right repo; a dir with shell syntax gets none", async () => {
    const { previewCommand } = await import("./engine.mjs");
    assert.deepEqual(previewCommand("reset", "git -C ../x reset --hard"), [
        "git",
        "-C",
        "../x",
        "status",
        "--short",
    ]);
    assert.equal(previewCommand("force", "git -C $X push -f"), null);
});
void test("payloads are judged: shell -c, eval, ssh, heredoc and pipe into a shell ask; mentions do not", () => {
    for (const [c, rule] of [
        tuple("bash -lc 'rm -rf src'", "rm"),
        tuple("sh -c -- 'git reset --hard'", "reset"),
        tuple('eval "git push -f"', "force"),
        tuple("ssh h 'git branch -D x'", "branch-delete"),
        tuple("echo cm0= | base64 -d | sh", "opaque"),
    ])
        assert.equal(outcome(defined(c)), `ask:${rule}`, c);
    for (const c of [
        "rg -c 'rm -rf x' f",
        "echo 'git reset --hard'",
        "ssh h 'rm -rf /tmp/x'",
    ])
        assert.equal(outcome(c), "allow", c);
});
void test("a worktree with an ignored local secret is not safe to force-remove; ignored build output is (G21)", async () => {
    const { worktreeFact } = await import("./engine.mjs");
    const run = (ignored) => (argv) => {
        if (argv[3] === "rev-parse")
            return "/r/.git/worktrees/x\n/r/.git\n\n";
        if (argv[3] === "status")
            return "";
        if (argv[3] === "rev-list")
            return "0\n";
        if (argv[3] === "ls-files")
            return ignored.map((f) => `${f}\0`).join("");
        return null;
    };
    assert.deepEqual(await worktreeFact("w", run([".env", "node_modules/a/index.js"])), { safe: false, why: "ignored secrets: .env" });
    // `git status --ignored` folds an ignored directory into one line; the file inside is still found
    assert.deepEqual(await worktreeFact("w", run(["certs/server.key"])), {
        safe: false,
        why: "ignored secrets: certs/server.key",
    });
    assert.deepEqual(await worktreeFact("w", run(["node_modules/a/index.js", "dist/b.js"])), { safe: true, why: "" });
    const many = Array.from({ length: 20001 }, (_, i) => `dist/${String(i)}.js`);
    assert.equal((await worktreeFact("w", run(many)))?.safe, false);
});
void test("temp paths: only the per-user macOS temp dir, never the tmux, X11 or ssh sockets (G18)", async () => {
    const { isTempPath } = await import("./engine.mjs");
    for (const p of [
        "/var/folders/ab",
        "/var/folders/ab/xyz",
        "/var/folders/ab/xyz/C/x",
        "/tmp/tmux-501",
        "/private/tmp/ssh-x/agent.1",
        "/tmp/.X11-unix/X0",
        "/tmp/com.apple.launchd.x",
    ])
        assert.equal(isTempPath(p, {}), false, p);
    for (const p of [
        "/var/folders/ab/xyz/T/tmp.1",
        "/tmp/x",
        "/private/tmp/claude-501/s",
    ])
        assert.equal(isTempPath(p, {}), true, p);
    assert.equal(isTempPath("/run/user/1000/tmp/x", { TMPDIR: "/run/user/1000/tmp" }), true);
});
void test("a cd piped or sent to the background is not followed (G23)", () => {
    for (const c of [
        "cd /tmp/a & rm -rf build",
        "cd /tmp/a | cat; rm -rf build",
        "x | cd /tmp/a; rm -rf build",
        "case x in a) cd /tmp/a;; esac; rm -rf build",
    ])
        assert.equal(decide(c, { env: {} }).action, "ask", c);
});
void test("a cd that may not have run holds only within its && chain; payloads the outer shell expands use its values (G23 review)", () => {
    const env = {
        HOME: "/Users/me",
        TMPDIR: "/var/folders/ab/xyz/T/",
        dirs: new Set(["/tmp/x", "/Users/me/repo"]),
    };
    for (const c of [
        "cd /tmp/x; rm -rf src",
        "cd /tmp/x\nrm -rf src",
        "cd /tmp/nope && rm -rf src",
        "cd /tmp/x; rmdir /tmp/x/a; rm -rf src",
    ])
        assert.equal(decide(c, { env }).action, "allow", c);
    for (const c of [
        "cd /tmp/nope; rm -rf src",
        "cd /tmp/nope; rm -rf src; (make test)",
        "[ -d /tmp/x ] && cd /tmp/x; rm -rf src",
        "false && cd /tmp/x; rm -rf build",
        "cd /tmp/nope && cd /tmp/x; rm -rf src",
        "cd /tmp/x &\nrm -rf src",
        "cd /tmp/x & # bg\nrm -rf src",
        "cd /tmp/x |\nrm -rf src",
        "true ||\ncd /tmp/x\nrm -rf src",
        "cd /tmp/x && make & rm -rf src",
        'bash -c "cd /tmp/x && rm -rf $PWD"',
        'sh -c "cd /tmp/x; rm -rf $PWD/src"',
        "bash <<EOF\ncd /tmp/x && rm -rf $PWD\nEOF",
        'echo "cd /tmp/x && rm -rf $PWD" | sh',
        'ssh h "cd /tmp/x && rm -rf $PWD"',
        'D=/Users/me/repo; bash -c "D=/tmp/x; rm -rf $D"',
        "PWD=/tmp/y; cd /Users/me/repo && rm -rf $PWD/src",
        // Round 2: something ran before the cd (it may have removed its directory), or the payload escapes `\$` for itself.
        "cd /Users/me/repo && git pull; cd /tmp/x; rm -rf src",
        "rm -rf /tmp/x; cd /tmp/x; rm -rf src",
        "mv /tmp/x /tmp/y; cd /tmp/x; rm -rf src",
        "rm -rf /tmp/x; bash -c 'cd /tmp/x; rm -rf src'",
        'cd /tmp/x && bash -c "cd /Users/me/repo && rm -rf \\$PWD"',
        'D=/tmp/x; bash -c "D=/Users/me/repo; rm -rf \\$D"',
        'cd /tmp/x && eval "cd /Users/me/repo; rm -rf \\$PWD/src"',
        'D=/tmp/x; echo "rm -rf \\$D/src" | bash',
    ])
        assert.notEqual(decide(c, { env }).action, "allow", c);
    // The shell runs these in the directory or with the value the guard resolves.
    for (const c of [
        "bash -c 'cd /tmp/x && rm -rf $PWD/a'",
        "ssh h 'cd /tmp/x && rm -rf $PWD/a'",
        'D=/tmp/x; ssh h "rm -rf $D/a"',
        "$(cd /tmp/x && rm -rf $PWD/a)",
    ])
        assert.equal(decide(c, { env }).action, "allow", c);
});
void test("a secret tool asked only for its usage is not a secret read (G24)", () => {
    for (const c of [
        "command -v bws op secret-tool; bws secret get --help 2>&1 | head -30",
        "bws secret get -h",
        "bw help get",
        "op help read",
        "gh auth token --help",
        "printenv --help",
    ])
        assert.equal(outcome(c, { state: { reminded: new Set(["read"]) } }), "allow", c);
    for (const c of [
        "bws secret get x",
        "bws secret get x | grep --help",
        "bws secret list && echo --help",
        "grep -h TOKEN .env",
        "bws secret get x; bws --help",
        "env | sort",
        // Review of #207: a file reader prints the file whatever `--help` says, and a flag's value is no help request.
        "cat .env --help",
        "head .env --help",
        "cat ~/.ssh/id_rsa --help",
        "cat .netrc --help",
        "source .env --help",
        "gh auth token --hostname --help",
    ])
        assert.equal(outcome(c), "ask:secrets", c);
});
void test("run: the hidden-gh check stays fast on stars and brace lists (#274 review)", () => {
    // In a child with a timeout: a regex per glob backtracked on a word of a hundred stars and hung the hook.
    const script = `
    import { evaluateCommand } from ${JSON.stringify(new URL("./engine.mjs", import.meta.url).href)};
    import { rules } from ${JSON.stringify(new URL("./rules.mjs", import.meta.url).href)};
    const lines = ['*'.repeat(150) + 'x api', '{' + Array(64).fill('*'.repeat(30) + 'x').join(',') + '} api', ('*'.repeat(100) + 'x; ').repeat(200), 'g' + '*'.repeat(10000) + 'q api', '[' + 'a'.repeat(5000) + ']h api', 'sudo -E '.repeat(2000) + 'x', 'timeout -s KILL 5 ' + 'g? '.repeat(5000), 'coproc '.repeat(3000) + 'x { make; }'];
    for (const command of lines) evaluateCommand({ command, state: { reminded: new Set() }, host: {}, run: { labels: { approval: 'agent-ok' } }, rules });
  `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        timeout: 10000,
        encoding: "utf8",
    });
    assert.equal(r.signal, null, "timed out");
    assert.equal(r.status, 0, r.stderr);
});
void test("run: the label check never throws and fails fast on a hang", () => {
    // In a child with a timeout, so a check that loops forever fails here in seconds instead of hanging the suite.
    const script = `
    import { touchesApprovalLabel } from ${JSON.stringify(new URL("./engine.mjs", import.meta.url).href)};
    const parts = ['gh', 'api', 'issue', 'edit', 'view', '-f', '-F=', '-fx=@', '-XPOST', '--input', '--jq', 'labels', 'agent-ok', '$(', '$\\'', '\`', '(', ')', '"', "'", '\\\\', '\\\\"', ';', '&&', '|', '#', '\\n', '\\0', '*', '=', 'X=', 'bash', '-c', ' ', 'jq', '\\v', '\\f', '\\u00a0', '\\u2028', '\\u3000', '\\ufeff'];
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647);
    const seen = new Set(), lengths = new Set();
    for (let n = 0; n < 20000; n++) {
      const length = next() % 40;
      lengths.add(length);
      const command = Array.from({ length }, () => { const p = parts[next() % parts.length]; seen.add(p); return p; }).join(next() % 2 ? ' ' : '');
      touchesApprovalLabel(command, 'agent-ok');
    }
    if (lengths.size !== 40) throw new Error('the generator skipped lengths: ' + lengths.size);
    if (seen.size !== parts.length) throw new Error('the generator skipped parts: ' + parts.filter((p) => !seen.has(p)).join(' '));
    for (const odd of ['gh "x', "gh 'x", 'gh issue view "agent-ok', "gh api '", 'gh \\\\', '"'.repeat(100000) + 'agent-ok', "'".repeat(100001) + 'agent-ok', '$(gh '.repeat(20000) + 'agent-ok', 'echo; ' + 'gh x '.repeat(20000), 'echo; gh ' + '-R x '.repeat(20000), '$\\{'.repeat(20000) + 'gh', 'echo hi; ' + 'gh api user; '.repeat(5000)]) touchesApprovalLabel(odd, 'agent-ok');
  `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        timeout: 10000,
        encoding: "utf8",
    });
    assert.equal(r.signal, null, "timed out");
    assert.equal(r.status, 0, r.stderr);
});
void test("push scan: the range is @{u}..HEAD with an upstream, the unpushed commits of a new branch, or a named source", async () => {
    const cases = [
        ["git push", {}, "@{u}..HEAD"],
        ["git push origin", {}, "@{u}..HEAD"],
        ["git push origin HEAD", {}, "@{u}..HEAD"],
        [
            "git push -u origin feat/new",
            { upstream: false },
            "feat/new --not --remotes=origin",
        ],
        ["git push -u origin", { upstream: false }, "HEAD --not --remotes=origin"],
        ["git push fork feat/y:feat/z", {}, "feat/y --not --remotes=fork"],
        ["gh pr create --fill", { upstream: false }, "HEAD --not --remotes=origin"],
        ["gh stack submit", {}, "@{u}..HEAD"],
        ["glab mr create --fill", {}, "@{u}..HEAD"],
        ['az repos pr create --title "feat: x"', {}, "@{u}..HEAD"],
    ];
    for (const [command, world, range] of cases) {
        const calls = [];
        const d = await verdict(command, { ...world, leaks: [] }, {}, calls);
        assert.deepEqual(scanned(calls), [range], command);
        assert.notEqual(d.action, "deny", command);
    }
});
void test("push scan: an empty range (everything already pushed) passes without running gitleaks", async () => {
    const calls = [];
    // a key that only an already-pushed commit holds is outside the range, so gitleaks never sees it
    const d = await verdict("git push origin feat/x", {
        ahead: { "feat/x --not --remotes=origin": 0 },
        leaks: [leak],
    }, {}, calls);
    assert.equal(d.action, "allow");
    assert.deepEqual(scanned(calls), []);
});
void test("push scan: a finding denies naming commit, file, line and rule, never the secret", async () => {
    const d = await verdict("git push", { leaks: [leak] });
    assert.equal(d.action, "deny");
    assert.equal(d.rule, "push-scan");
    assert.match(defined(d.reason), /Secret scan found 1 finding in commits about to be pushed: 1234567 app\.env:3 \(aws-access-token\)/);
    assert.match(defined(d.reason), /rotate it if ever shared/);
    assert.match(defined(d.reason), /Never bypass the scan/);
    assert.doesNotMatch(defined(d.reason), /AKIA|EXAMPLE/);
    assert.deepEqual(d.attrs, { findings: 1, private_findings: 0 });
    const many = await verdict("git push", {
        leaks: Array.from({ length: 7 }, (_, i) => ({ ...leak, StartLine: i + 1 })),
    });
    assert.match(defined(many.reason), /found 7 findings/);
    assert.match(defined(many.reason), /\+2 more/);
    assert.equal(defined(many.reason).match(/app\.env:/g)?.length, 5);
});
void test("push scan: --no-verify always asks, even on a lease push to a feature branch", () => {
    for (const c of [
        "git push --no-verify origin feat/x",
        "git push --no-verify --force-with-lease origin feat/x",
        "git push origin feat/x --no-verify",
    ]) {
        const d = decide(c);
        assert.equal(d.action, "ask", c);
        assert.equal(d.rule, "no-verify", c);
        assert.match(defined(d.reason), /skips the pre-push secret scan/);
    }
});
void test("push scan: a finding denies even when a risky rule on the same push only asks", async () => {
    for (const c of [
        "git push --no-verify origin feat/x",
        "git push --force origin feat/x",
    ]) {
        const d = await verdict(c, { leaks: [leak] });
        assert.equal(d.action, "deny", c);
        assert.equal(d.rule, "push-scan", c);
        assert.match(defined(d.reason), /Secret scan found 1 finding.*app\.env:3/, c);
        assert.doesNotMatch(defined(d.reason), /AKIA/, c);
    }
    // a clean scan leaves the risky ask as it was
    const clean = await verdict("git push --no-verify origin feat/x", {
        leaks: [],
    });
    assert.equal(clean.action, "ask");
    assert.equal(clean.rule, "no-verify");
});
void test("push scan: --all and --branches scan local branches, --mirror every local ref, --tags every tag, beside named refspecs", async () => {
    const cases = [
        ["git push --all origin", ["--branches --not --remotes=origin"]],
        ["git push --branches fork", ["--branches --not --remotes=fork"]],
        ["git push --mirror origin", ["--all --not --remotes=origin"]],
        ["git push origin --all", ["--branches --not --remotes=origin"]],
        ["git push --tags origin", ["--tags --not --remotes=origin"]],
        [
            "git push --tags origin feat/x",
            ["feat/x --not --remotes=origin", "--tags --not --remotes=origin"],
        ],
    ];
    for (const [command, ranges] of cases) {
        const calls = [];
        const d = await verdict(command, { leaks: [leak] }, {}, calls);
        assert.deepEqual(scanned(calls), ranges, command);
        assert.equal(d.action, "deny", command);
    }
});
void test("pr-batch: a file shared with another open PR of yours denies, listing the four split reasons", async () => {
    const d = await batch("gh pr create --fill", {
        prs: [pr(7, "feat/old", "src/a.ts", "docs/x.md")],
        changed: "src/a.ts\nsrc/b.ts\n",
    });
    assert.equal(d.action, "deny");
    assert.equal(d.rule, "pr-batch");
    assert.match(defined(d.reason), /PR #7 already touches src\/a\.ts and no running session owns its branch `feat\/old`: commit to that branch instead/);
    assert.match(defined(d.reason), /separate-release, sensitive-change, forced-stack, other-owner/);
    assert.deepEqual(d.attrs, { reason: "none" });
    for (const c of [
        "gh stack submit",
        "glab mr create --fill",
        'az repos pr create --title "feat: x"',
    ])
        assert.equal((await batch(c, {
            prs: [pr(7, "feat/old", "src/a.ts")],
            changed: "src/a.ts\n",
        })).action, "deny", c);
});
void test("pr-batch: a stack layer needs no Split-Reason: the layer below is no overlap and own files are diffed from it", async () => {
    const layer = {
        below: ["feat/a"],
        changed: "src/a.ts\nsrc/b.ts\n",
        diffs: { "origin/feat/a": "src/b.ts\n" },
    };
    const d = await batch("gh pr create --base feat/a --fill", {
        ...layer,
        prs: [pr(7, "feat/a", "src/a.ts", "src/b.ts")],
    });
    assert.equal(d.action, "allow");
    assert.equal(d.rule, undefined);
    // A third PR (not below) on the layer's own file still denies.
    const third = await batch("gh pr create --base feat/a --fill", {
        ...layer,
        prs: [pr(7, "feat/a", "src/a.ts"), pr(8, "feat/c", "src/b.ts")],
    });
    assert.equal(third.action, "deny");
    assert.equal(third.rule, "pr-batch");
    assert.deepEqual(third.attrs, { reason: "none" });
    assert.match(defined(third.reason), /PR #8/);
    assert.match(defined(third.reason), /stack layer: rebuild it on `feat\/c` and open it with `gh pr create --base feat\/c` \(no Split-Reason needed\)/);
    // A file changed only in the layer below does not count against a third PR.
    assert.equal((await batch("gh pr create --base feat/a --fill", {
        ...layer,
        prs: [pr(7, "feat/a", "src/a.ts"), pr(8, "feat/c", "src/a.ts")],
    })).action, "allow");
    // gh stack submit from the top layer, the lower layers open.
    assert.equal((await batch("gh stack submit", {
        below: ["feat/a", "feat/m"],
        changed: "src/a.ts\nsrc/m.ts\nsrc/t.ts\n",
        diffs: {
            "origin/feat/a": "src/m.ts\nsrc/t.ts\n",
            "origin/feat/m": "src/t.ts\n",
        },
        prs: [pr(7, "feat/a", "src/a.ts"), pr(8, "feat/m", "src/m.ts")],
    })).action, "allow");
    // A PR that is not an ancestor stays an overlap.
    assert.equal((await batch("gh pr create --fill", {
        prs: [pr(7, "feat/a", "src/a.ts")],
    })).rule, "pr-batch");
});
// The layer-below exemption depends on the create's base: only a base that already holds the PR below keeps its
// commits out of the new PR. Against the default branch or an unrelated branch the new PR carries #7's files and
// pr-batch must still deny, with no stack facts involved.
for (const command of [
    "gh pr create --fill",
    "gh pr create --base main --fill",
    "gh pr create --base feat/unrelated --fill",
    "glab mr create --fill",
    'az repos pr create --title "feat: x"',
])
    void test(`pr-batch: \`${command}\` on a branch built on #7 still overlaps #7`, async () => {
        const d = await batch(command, {
            below: ["feat/a"],
            changed: "src/a.ts\nsrc/b.ts\n",
            diffs: { "origin/feat/a": "src/b.ts\n" },
            prs: [pr(7, "feat/a", "src/a.ts")],
        });
        assert.equal(d.rule, "pr-batch");
        assert.match(defined(d.reason), /PR #7/);
    });
void test("pr-batch: a create whose base holds the layer below (its head, or a descendant of it) is no overlap; gh stack submit is exempt", async () => {
    const world = {
        below: ["feat/a"],
        changed: "src/a.ts\nsrc/b.ts\n",
        contains: { "feat/d": ["feat/a"] },
        diffs: { "origin/feat/a": "src/b.ts\n" },
        prs: [pr(7, "feat/a", "src/a.ts")],
    };
    for (const c of [
        "gh pr create --base feat/a --fill",
        "gh pr create -B feat/a --fill",
        "gh pr create --base feat/d --fill",
        "gh stack submit",
    ])
        assert.equal((await batch(c, world)).action, "allow", c);
});
void test("pr-batch: a PR whose branch another worktree holds gets a hint, not a deny", async () => {
    const d = await batch("gh pr create", {
        prs: [pr(7, "feat/old", "src/a.ts")],
        trees: "worktree /r\nbranch refs/heads/feat/new\n\nworktree /other/wt\nbranch refs/heads/feat/old\n",
    });
    assert.equal(d.action, "allow");
    assert.match(defined(d.context), /PR #7 \(`feat\/old`, checked out in `\/other\/wt`\) touches src\/a\.ts: coordinate with that session/);
});
void test("pr-batch: each Split-Reason value passes and is logged; free text, other, empty and a misspelling deny", async () => {
    for (const reason of [
        "separate-release",
        "sensitive-change",
        "forced-stack",
        "other-owner",
    ]) {
        const calls = [];
        const ok = await batch(`gh pr create --body "Fix.\n\nSplit-Reason: ${reason}"`, { prs: [pr(7, "feat/old", "src/a.ts")] }, () => null, calls);
        assert.equal(ok.action, "allow", reason);
        assert.equal(ok.prBatch, reason);
        assert.deepEqual(calls, [], "a given reason needs no lookups");
    }
    const world = { prs: [pr(7, "feat/old", "src/a.ts")] };
    assert.equal((await batch('gh pr create --body "x\nSplit-Reason:  Separate-Release \n"', world)).prBatch, "separate-release");
    for (const body of [
        "Split-Reason: I need two PRs here",
        "Split-Reason: other",
        "Split-Reason:",
        "Split-Reason: separate-relase",
        "Split-Reason: forced-stack, other-owner",
    ]) {
        const d = await batch(`gh pr create --body "x\n${body}"`, world);
        assert.equal(d.action, "deny", body);
        assert.equal(d.reason, "Split-Reason must be one of: separate-release, sensitive-change, forced-stack, other-owner", body);
        assert.deepEqual(d.attrs, { reason: "invalid" });
    }
});
void test("pr-batch: the reason can come from the body file or a SPLIT_REASON prefix (gh stack submit too)", async () => {
    const world = { prs: [pr(7, "feat/old", "src/a.ts")] };
    const file = await batch("gh pr create --body-file /tmp/body.md", world, (p) => p === "/tmp/body.md" ? "Summary\n\nSplit-Reason: forced-stack\n" : null);
    assert.equal(file.prBatch, "forced-stack");
    const bad = await batch("gh pr create -F /tmp/body.md", world, () => "Split-Reason: nope\n");
    assert.equal(bad.action, "deny");
    const unreadable = await batch("gh pr create --body-file /tmp/none.md", world);
    assert.equal(unreadable.action, "deny", "an unreadable file carries no reason");
    const env = await batch("SPLIT_REASON=other-owner gh stack submit", world);
    assert.equal(env.action, "allow");
    assert.equal(env.prBatch, "other-owner");
    for (const c of [
        "SPLIT_REASON=whatever gh stack submit",
        "SPLIT_REASON= gh stack submit",
        'SPLIT_REASON="" gh stack submit',
    ])
        assert.equal((await batch(c, world)).action, "deny", c);
    assert.equal((await batch('SPLIT_REASON="Forced-Stack" gh stack submit', world)).prBatch, "forced-stack");
});
