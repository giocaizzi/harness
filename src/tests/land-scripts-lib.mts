// Shared by tests/land-scripts-sh.test.mjs and tests/land-scripts-ps1.test.mjs: the tests of
// plugins/dev-tools/skills/land/scripts/{resync-after-squash,verify-merge-only}.{sh,ps1}, against a temp repo with a bare origin. The .sh runs on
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
export function exec(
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
