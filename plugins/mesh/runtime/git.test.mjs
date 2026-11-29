import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workFacts } from "./git.mjs";
import { enroll, rig } from "./testkit.mjs";
import { run } from "./process.mjs";
/** A runner that answers the three rev-parse questions; null stands for git failing. */
const git = (answers) => (_command, args) => {
    if (args.includes("--git-common-dir"))
        return answers.common;
    if (args.includes("--show-toplevel"))
        return answers.top;
    return answers.head;
};
void test("workFacts: a plain checkout is its own repo and worktree", () => {
    assert.deepEqual(workFacts("/nonexistent/app/sub", git({
        common: "/nonexistent/app/.git\n",
        top: "/nonexistent/app\n",
        head: "main\n",
    })), {
        cwd: "/nonexistent/app/sub",
        repo: "/nonexistent/app",
        worktree: "/nonexistent/app",
        branch: "main",
    });
});
void test("workFacts: a linked worktree keeps the main checkout as its repo", () => {
    assert.deepEqual(workFacts("/nonexistent/wt/feat", git({
        common: "/nonexistent/app/.git",
        top: "/nonexistent/wt/feat",
        head: "feat",
    })), {
        cwd: "/nonexistent/wt/feat",
        repo: "/nonexistent/app",
        worktree: "/nonexistent/wt/feat",
        branch: "feat",
    });
});
void test("workFacts: a bare repository is the common directory, with no worktree", () => {
    assert.deepEqual(workFacts("/nonexistent/app.git", git({ common: "/nonexistent/app.git", top: null, head: "main" })), {
        cwd: "/nonexistent/app.git",
        repo: "/nonexistent/app.git",
        worktree: null,
        branch: "main",
    });
});
void test("workFacts: a detached head has no branch; outside git everything is null", () => {
    assert.equal(workFacts("/nonexistent/a", git({ common: "/nonexistent/.git", top: "/nonexistent", head: "HEAD" })).branch, null);
    assert.deepEqual(workFacts("/nonexistent/a", git({ common: null, top: null, head: null })), { cwd: "/nonexistent/a", repo: null, worktree: null, branch: null });
});
void test("real git: two worktrees share a repo, differ in worktree, and the default broadcast crosses them", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mesh-git-")));
    const r = rig();
    try {
        const main = join(root, "app");
        const linked = join(root, "linked");
        mkdirSync(main);
        const g = (cwd, ...args) => {
            execFileSync("git", [
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "commit.gpgsign=false",
                ...args,
            ], { cwd, stdio: "ignore" });
        };
        g(main, "init", "-q", "-b", "main");
        g(main, "commit", "-q", "--allow-empty", "-m", "init");
        g(main, "worktree", "add", "-q", linked, "-b", "feat");
        const a = workFacts(main, run);
        const b = workFacts(linked, run);
        assert.equal(a.repo, main);
        assert.equal(b.repo, a.repo);
        assert.equal(a.worktree, main);
        assert.equal(b.worktree, linked);
        assert.equal(b.branch, "feat");
        enroll(r, { id: "claude-a", ...a });
        enroll(r, { id: "omp-b", harness: "omp", ...b });
        const sent = r.mesh.broadcast("claude-a", "hello worktree", {});
        assert.ok("sent" in sent);
        assert.deepEqual(sent.sent.map((e) => e.id), ["omp-b"]);
        assert.equal(r.store.pending("omp-b").length, 1);
    }
    finally {
        r.cleanup();
        rmSync(root, { recursive: true, force: true });
    }
});
void test("real git: a path with spaces reached through a symlink and a detached head give the canonical repo", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mesh-git-")));
    try {
        const main = join(root, "my repo");
        const link = join(root, "link");
        mkdirSync(main);
        symlinkSync(main, link);
        const g = (...args) => {
            execFileSync("git", [
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.invalid",
                "-c",
                "commit.gpgsign=false",
                ...args,
            ], { cwd: main, stdio: "ignore" });
        };
        g("init", "-q", "-b", "main");
        g("commit", "-q", "--allow-empty", "-m", "init");
        g("checkout", "-q", "--detach");
        const viaLink = workFacts(link, run);
        const direct = workFacts(main, run);
        assert.deepEqual(viaLink, direct);
        assert.equal(direct.repo, main);
        assert.equal(direct.worktree, main);
        assert.equal(direct.branch, null);
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});
// Review finding: `--path-format=absolute` needs git 2.31; an older git fails the call and the session loses its repo.
void test("workFacts: a git without --path-format still finds the repository", () => {
    const old = (_command, args) => {
        if (args.includes("--path-format=absolute"))
            return null;
        if (args.includes("--git-common-dir"))
            return "/nonexistent/app/.git";
        if (args.includes("--show-toplevel"))
            return "/nonexistent/app";
        return "main";
    };
    const facts = workFacts("/nonexistent/app", old);
    assert.equal(facts.repo, "/nonexistent/app");
    assert.equal(facts.worktree, "/nonexistent/app");
    const relative = (_command, args) => args.includes("--path-format=absolute")
        ? null
        : args.includes("--git-common-dir")
            ? ".git"
            : args.includes("--show-toplevel")
                ? "/nonexistent/app"
                : "main";
    assert.equal(workFacts("/nonexistent/app", relative).repo, "/nonexistent/app");
});
