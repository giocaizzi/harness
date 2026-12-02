import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCommand, evaluateEdit, tagFacts, touchesApprovalLabel, ghHidden, ghUnseen, } from "./engine.mjs";
import { rules } from "./rules.mjs";
function defined(value) {
    if (value === undefined || value === null)
        throw new Error("Missing expected value");
    return value;
}
const fresh = () => ({ reminded: new Set() });
const calm = { load1: 2, freeGb: 100 };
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
void test("CI commands and pipeline files hint at ci-cd or github-actions once, quiet with either loaded", () => {
    for (const command of [
        "actionlint",
        "gh workflow run ci.yml --ref feat/x",
        "gh run rerun 123 --failed",
        "glab ci lint",
        "az pipelines run --name ci",
    ]) {
        const state = fresh();
        const first = evaluateCommand({ command, state, host: calm, rules });
        assert.equal(first.rule, "ci-local", command);
        assert.equal(first.action, "allow", command);
        assert.equal(first.remind, true, command);
        assert.equal(evaluateCommand({ command, state, host: calm, rules }).rule, undefined, command);
        for (const loaded of ["dev-tools:ci-cd", "github-actions"])
            assert.equal(evaluateCommand({
                command,
                loadedSkills: new Set([loaded]),
                state: fresh(),
                host: calm,
                rules,
            }).remind, undefined, `${command} with ${loaded}`);
    }
    // `--log-failed` is a CI fix on a PR: pr-fix keeps it.
    assert.equal(evaluateCommand({
        command: "gh run view 1 --log-failed",
        state: fresh(),
        host: calm,
        rules,
    }).rule, "pr-fix");
    for (const command of [
        "grep actionlint Makefile",
        "gh run list --workflow ci.yml",
        "gh run watch 123",
        "az pipelines runs list --branch main",
    ])
        assert.equal(evaluateCommand({ command, state: fresh(), host: calm, rules }).rule, undefined, command);
    const rule = (path) => evaluateEdit({ path, state: fresh(), rules }).rule;
    for (const path of [
        ".github/workflows/ci.yml",
        "/r/.github/workflows/release.yaml",
        ".github/actions/setup/action.yml",
        "C:\\r\\.github\\workflows\\ci.yml",
    ])
        assert.equal(rule(path), "gha-file", path);
    for (const path of [
        ".gitlab-ci.yml",
        ".gitlab/ci/test.yml",
        "azure-pipelines.yml",
        "build/azure-pipelines-release.yaml",
        "Jenkinsfile",
        ".circleci/config.yml",
        ".buildkite/pipeline.yml",
        "bitbucket-pipelines.yml",
        ".woodpecker.yml",
    ])
        assert.equal(rule(path), "ci-file", path);
    for (const path of [
        ".github/dependabot.yml",
        ".github/workflows/README.md",
        "docs/ci.yml",
    ])
        assert.notEqual(rule(path), "gha-file", path);
    assert.equal(evaluateEdit({
        path: ".github/workflows/ci.yml",
        loadedSkills: new Set(["dev-tools:ci-cd"]),
        state: fresh(),
        rules,
    }).rule, undefined);
});
void test("a shell-only file read hints at the read tool once, only where the harness has one", () => {
    const state = fresh();
    for (const c of [
        "cat src/a.py",
        "head -n 20 README.md",
        "sed -n 1,40p x.ts",
        "tail -50 log.txt",
    ]) {
        assert.equal(evaluateCommand({
            command: c,
            state: fresh(),
            host: calm,
            readTool: true,
            rules,
        }).rule, "read", c);
        assert.equal(evaluateCommand({
            command: c,
            state: fresh(),
            host: calm,
            readTool: false,
            rules,
        }).rule, undefined, c);
    }
    for (const c of [
        "cat a | grep x",
        "cd x && cat a",
        "cat <<EOF",
        "cat $(ls)",
        "head -c 10 /dev/urandom > f",
    ])
        assert.equal(evaluateCommand({
            command: c,
            state: fresh(),
            host: calm,
            readTool: true,
            rules,
        }).rule, undefined, c);
    assert.equal(evaluateCommand({
        command: "cat a",
        state,
        host: calm,
        readTool: true,
        rules,
    }).rule, "read");
    assert.equal(evaluateCommand({
        command: "cat b",
        state,
        host: calm,
        readTool: true,
        rules,
    }).rule, undefined);
});
void test("git's global options before the subcommand hide no rule", () => {
    for (const [c, want] of [
        tuple("git -C x reset --hard", "ask:reset"),
        tuple("git -C x push --force", "ask:force"),
        tuple("git -C x worktree remove --force y", "ask:worktree-rm"),
        tuple("git -c core.editor=true reset --hard", "ask:reset"),
        tuple("git --git-dir=.git --work-tree=. reset --hard", "ask:reset"),
        tuple("git --git-dir .git --work-tree . reset --hard", "ask:reset"),
        tuple("git --no-pager push -f origin x", "ask:force"),
        tuple("git -C a -c k=v --no-pager reset --hard", "ask:reset"),
        tuple('git -c "user.name=a b" -C x clean -fd', "ask:clean"),
        tuple("git push https://h/r.git --force main", "ask:force"), // a `.git` URL is not a git command whose options to drop
        tuple('git -C x commit -m "fix: ok"', "deny:commit"),
        tuple("git -C x worktree add ../y", "deny:worktree"),
        tuple("git -C x tag v1.2.0", "deny:release"),
    ])
        assert.equal(outcome(defined(c)), want, c);
    const run = (c) => evaluateCommand({
        command: c,
        loadedSkills: new Set(["ship"]),
        state: fresh(),
        host: calm,
        rules,
    });
    assert.equal(run('git -C x commit -m "bad title"').rule, "title");
    assert.equal(run("git -c core.editor=true commit -m 'Update readme'").rule, "title");
    assert.equal(run('git -C x commit -m "fix: ok"').action, "allow");
    for (const c of [
        "git --version",
        "git -C x status",
        "git -C x push origin feat/x",
        "git --no-pager log -n 3",
    ])
        assert.equal(outcome(c), "allow", c);
});
void test("shell file edits remind once toward the edit tool; reads, temp and stream writes do not", () => {
    const env = {
        TMPDIR: "/var/folders/ab/T/",
        TEMP: "C:\\Users\\u\\AppData\\Local\\Temp",
    };
    for (const c of [
        "sed -i 's/a/b/' f.txt",
        "sed -i '' -e 's/a/b/' f.txt",
        "sed -E -i.bak 's/a/b/' f",
        "perl -pi -e 's/a/b/' f.txt",
        "perl -i -pe 's/a/b/' f",
        'python3 - <<EOF\nopen("a.txt", "w").write("x")\nEOF',
        "python3 -c \"open('a.txt','w').write('x')\"",
        "uv run python -c \"from pathlib import Path; Path('a').write_text('x')\"",
        'python3 <<EOF\nwith open(os.path.join(d, "f"), mode="a") as f: f.write("x")\nEOF',
        "node -e \"require('fs').writeFileSync('a.json', '{}')\"",
        "cat > f.txt <<EOF\nx\nEOF",
        "cat <<EOF > f.txt\nx\nEOF",
        "echo x | tee f.txt",
        "echo x | tee -a /tmp/x f.txt",
        "echo x > f.txt",
        "printf x >> f.txt",
        "echo x 1> f.txt",
        "echo x &> f.txt",
        "sudo echo x > /etc/hosts",
        "Set-Content -Path f.txt -Value x",
        "'x' | Out-File notes.md",
    ])
        assert.equal(outcome(c, { env }), "remind:edit", c);
    for (const c of [
        "echo x > /dev/null",
        "echo x > /tmp/f",
        "echo x >&2",
        "echo x 2>&1",
        'echo x > "$TMPDIR/f"',
        "S=$(mktemp); echo x > $S",
        "echo x | tee /dev/stderr",
        'echo "a > b"',
        "sed -n 's/x/y/p' f",
        "sed -e s/a/b/ f",
        "perl -Ilib -Mstrict t.pl",
        'python3 -c "print(1)"',
        "python3 -c \"open('a.txt').read()\"",
        "python3 -c \"open('/tmp/x', 'w').write('1')\"",
        "python3 -c \"import sys; sys.stdout.write('x')\"",
        "make test 2> err.log",
        "Set-Content $env:TEMP\\x -Value 1",
        "Out-File $null",
        'grep -c "a > b" f',
    ])
        assert.notEqual(outcome(c, { env }), "remind:edit", c);
    const state = fresh();
    assert.equal(evaluateCommand({ command: "echo x > a", state, host: calm, rules }).rule, "edit");
    assert.equal(evaluateCommand({ command: "echo x > b", state, host: calm, rules }).rule, undefined);
});
void test("generic false positives stay fixed", () => {
    for (const c of [
        "git push --force-with-lease origin fix/main-menu",
        "git push --force-with-lease origin main-ui",
        "git worktree remove x && rm -f y",
        "Remove-Item x; Get-ChildItem -Recurse",
        "gh pr merge 1 --squash && echo --admin",
    ])
        assert.doesNotMatch(outcome(c), /^ask/, c);
    assert.equal(outcome("git push --force-with-lease origin refs/heads/main"), "ask:force");
    assert.equal(evaluateCommand({
        command: "git commit-graph write",
        state: fresh(),
        host: calm,
        rules,
    }).rule, undefined);
});
void test("readable asks: what the risky part does, the step on its own, where it runs and the rule", () => {
    const ask = (command) => evaluateCommand({
        command,
        state: fresh(),
        host: calm,
        loadedSkills: new Set(["ship"]),
        rules,
    });
    const rm = ask("git status && cd sub && rm -rf build dist");
    assert.equal(rm.action, "ask");
    assert.match(defined(rm.reason), /^Risky command: Deletes 2 paths recursively: sub\/build, sub\/dist\.\nStep: rm -rf build dist\nRule: rm \(recursive delete\)$/);
    assert.match(defined(ask("ssh deploy@host.example 'cd /srv && rm -rf data'").reason), /Deletes recursively: \/srv\/data on host\.example\.\nStep: rm -rf data/);
    assert.match(defined(ask("git push -f origin feat").reason), /^Risky command: Force-pushes origin feat\.\nRule: force/);
    assert.match(defined(ask("git branch -D a b").reason), /Deletes branches a, b/);
    assert.match(defined(ask("git reset --hard").reason), /Discards uncommitted changes/);
    assert.match(defined(ask("xargs rm -rf").reason), /paths it cannot read/);
});
void test('readable asks: a risky step in a chain of more than 3, or next to 2 others in a payload, is denied with "split it out"', () => {
    const d = (command) => evaluateCommand({
        command,
        state: fresh(),
        host: calm,
        loadedSkills: new Set(["ship"]),
        rules,
    });
    for (const c of [
        "cd app && make && make test && rm -rf src",
        "bash -c 'cd /srv; make; rm -rf src'",
        "ssh h 'cd /srv && docker compose pull && rm -rf data'",
        "eval 'a; b; git reset --hard'",
    ]) {
        const r = d(c);
        assert.deepEqual([r.action, r.split], ["deny", true], c);
        assert.match(defined(r.reason), /Run the risky step as its own simple command/, c);
    }
    for (const c of [
        "cd app && make && rm -rf src",
        "ssh h 'cd /srv && rm -rf data'",
        "bash -c 'rm -rf src'",
        "for w in a b c d; do rm -rf $w; done",
    ])
        assert.equal(d(c).action, "ask", c);
});
void test("a heavy command on another host does not trip the local host guard", () => {
    const strained = { load1: 99, freeGb: 100 };
    assert.equal(evaluateCommand({
        command: "ssh h 'make test'",
        state: fresh(),
        host: strained,
        rules,
    }).action, "allow");
    assert.equal(evaluateCommand({
        command: "bash -c 'make test'",
        state: fresh(),
        host: strained,
        rules,
    }).rule, "host");
});
void test("git tag -f or -d of a tag no remote has is not a release; anything else still is (G24)", async () => {
    const calls = [];
    const run = (argv) => {
        calls.push(argv.join(" "));
        if (argv[3] === "remote")
            return "origin\nupstream\n";
        if (argv[3] === "ls-remote")
            return argv.at(-1) === "refs/tags/shared"
                ? "abc\trefs/tags/shared\n"
                : argv.at(-1) === "refs/tags/flaky"
                    ? null
                    : "";
        return null;
    };
    const decideWith = async (c) => evaluateCommand({
        command: c,
        state: fresh(),
        host: calm,
        rules,
        tags: await tagFacts(c, rules, run),
    });
    for (const c of [
        "git tag -f m4-old-a d4759d4",
        "git tag -d m4-old-a m4-old-b",
        "git status --short | head -3; git tag -f m4-old-a d4759d4 >/dev/null",
        "git -C /r tag --delete scratch",
        "git tag -f m4-old-a && gh api repos/o/r/pulls --jq .[].number",
    ])
        assert.equal((await decideWith(c)).action, "allow", c);
    assert.ok(calls.includes("git -C . ls-remote --tags upstream refs/tags/m4-old-a"), "every remote is asked");
    for (const c of [
        "git tag -f shared",
        "git tag -d flaky",
        "git tag -f v1.2.0",
        "git tag -d 1.0.0",
        "git tag scratch",
        "git tag -a -f x -m y",
        "git tag -f m4 && npm version patch",
        "ssh h 'git tag -d x'",
        "git tag -f $T",
        "git tag -f m4-old-a && git push origin m4-old-a",
        "git tag -f m4-old-a && git push --tags",
        "git tag -d m4-old-a && gh release create m4-old-a",
        "git tag -f m4-old-a && gh api -X POST repos/o/r/git/refs -f ref=refs/tags/m4-old-a",
        // #208: the ref in a quoted field or an --input file.
        "git tag -f m4-old-a && gh api -X POST repos/o/r/git/refs -f 'ref=refs/tags/m4-old-a' -f sha=abc",
        "git tag -f m4-old-a && gh api -X POST repos/o/r/git/refs --input body.json",
        "git tag -d m4-old-a && gh api repos/o/r/git/refs --input body.json",
    ])
        assert.equal((await decideWith(c)).rule, "release", c);
});
void test("run: a command naming the approval label is denied unless it only reads", () => {
    const run = (command, facts = { labels: { approval: "agent-ok" } }) => evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
    for (const c of [
        // Adding, in every spelling.
        "gh issue edit 7 --add-label agent-ok",
        'gh issue edit 7 --add-label "needs-owner, Agent-OK"',
        "gh pr edit 3 --add-label=agent-ok",
        "gh issue create -t x -l agent-ok",
        "gh issue create -t x -lagent-ok",
        "gh issue create -t x -l=agent-ok",
        "gh issue edit 7 --add-label agent-o'k'",
        "gh issue edit 7 --add-label agent\\-ok",
        'gh issue edit 7 --body "a; b" --add-label agent-ok',
        'gh issue edit 7 --title "x | y" --add-label agent-ok',
        "gh issue -R o/r edit 7 --add-label agent-ok",
        'gh issue edit 7 --add-label "$(echo agent-ok)"',
        'gh api repos/o/r/issues/7/labels -f "labels[]=agent-ok"',
        'gh api repos/o/r/issues/7/labels -f labels[]=agent-ok -H "X: --method GET"',
        "gh api -X GET -X POST repos/o/r/issues/7/labels -f labels[]=agent-ok",
        "gh api -X GET repos/o/r/issues/7/labels -f labels[]=agent-ok",
        "gh api repos/o/r/issues/7/labels -f labels[]=agent-ok -f note=/comments",
        "gh api repos/o/r/issues/7/labels -f=labels[]=agent-ok",
        "gh api repos/o/r/issues/7/labels -flabels[]=agent-ok",
        "gh api repos/o/r/issues/7/labels -iflabels[]=agent-ok",
        "gh api -XPUT repos/o/r/issues/7/labels -f labels[]=agent-ok",
        "gh api -X POST repos/o/r/labels -f name=agent-ok",
        'bash -c "gh issue edit 7 --add-label agent-ok"',
        'eval "gh issue edit 7 --add-label agent-ok"',
        // Every command position: substitutions, assignments, separators, wrappers.
        "X=$(gh issue edit 7 --add-label agent-ok)",
        'URL="$(gh issue create -t t -b b --label agent-ok)"',
        "export URL=$(gh pr create --label agent-ok -t t -b b)",
        'local u="$(gh issue create --label agent-ok -t t -b b)"',
        "X=`gh issue edit 7 --add-label agent-ok`",
        "R=$(gh api -X POST repos/o/r/issues/7/labels -f labels[]=agent-ok)",
        'echo "$(gh -R o/r issue edit 7 --add-label agent-ok)"',
        "X=$(cd x && gh issue edit 7 --add-label agent-ok)",
        "cat <(gh issue edit 7 --add-label agent-ok)",
        "cd x; gh issue edit 7 --add-label agent-ok",
        "true && gh pr edit 3 --add-label agent-ok",
        "false || gh issue edit 7 --add-label agent-ok",
        "echo x | gh issue edit 7 --add-label agent-ok",
        "echo 7 | xargs gh issue edit --add-label agent-ok",
        "env A=1 gh issue edit 7 --add-label agent-ok",
        "command gh issue edit 7 --add-label agent-ok",
        "time gh issue edit 7 --add-label agent-ok",
        "sudo gh issue edit 7 --add-label agent-ok",
        "GH=gh; $GH issue edit 7 --add-label agent-ok",
        'curl -X POST -d \'{"labels":["agent-ok"]}\' https://api.github.com/repos/o/r/issues/7/labels',
        // Flags after a substitution (round 4).
        "gh issue edit $(gh issue list --json number -q .[0].number) --add-label agent-ok",
        "gh pr edit $(gh pr view --json number -q .number) --add-label agent-ok",
        "gh issue edit `cat n` --add-label agent-ok",
        "gh issue edit 7 --repo $(git remote get-url origin) --add-label agent-ok",
        "gh issue create --title $(date +%F) --label agent-ok -b b",
        "gh pr create -t $(git branch --show-current) -b b --label agent-ok",
        "gh issue create --title t --body $(cat b) --label agent-ok",
        "gh issue edit $((N+1)) --add-label agent-ok",
        "gh api -X POST repos/o/r/issues/$(cat n)/labels -f labels[]=agent-ok",
        // Removing is the owner's too; text that names the label fails closed.
        "gh issue edit 7 --remove-label agent-ok",
        "gh issue edit 7 --add-label needs-grooming --remove-label agent-ok",
        "gh api -X DELETE repos/o/r/issues/7/labels/agent-ok",
        'gh issue comment 7 --body "please re-apply agent-ok"',
        'gh api repos/o/r/issues/7/comments -f body="please re-apply agent-ok"',
        'git commit -m "docs: gh issue edit --add-label agent-ok is denied"',
        'gh issue create --label bug --title "support agent-ok"',
        // Anything but one plain gh read fails closed, even a read: piped, chained, substituted, wrapped, escaped.
        "L=$(gh issue list --label agent-ok)",
        "gh issue list --label agent-ok | jq length",
        "gh issue list --label agent-ok > out.json",
        "gh issue list --label agent-ok && gh issue edit 7 --add-label agent-ok",
        "grep -rn agent-ok .factory/config.yaml",
        "gh issue view 7 --web --json labels -q '.labels[] | select(.name == \"agent-ok\")'",
        "gh pr view 3 -cw -q '\"agent-ok\"'",
        "GH_BROWSER=x gh issue view 7 --json labels -q '\"agent-ok\"'",
        "gh api repos/o/r/issues/7/labels * --jq '\"agent-ok\"'",
        "gh issue view 7 --json labels -q '\"agent-ok\"' *",
        'gh issue list --label agent-ok --search "$(gh issue edit 7 --add-label agent-ok)"',
        'gh api repos/o/r/issues/7/labels --jq "agent-ok" --slurpx',
        "gh api repos/o/r/issues/7/labels -z --jq '\"agent-ok\"'",
        "gh issue list --label agent-ok\ngh issue edit 7 --add-label agent-ok",
        "gh issue list --label agent-ok # ' ; gh issue edit 7 --add-label agent-ok",
        // Round 5: escapes, ANSI-C quotes, comments, prefixes, exec flags.
        'echo "a \\"b\\"" && gh issue edit 7 --add-label agent-ok',
        'echo "\\"" ; gh issue edit 7 --add-label agent-ok ; echo "\\""',
        "echo $'\\'' ; gh issue edit 7 --add-label agent-ok ; echo $'\\''",
        'echo x #"\ngh issue edit 7 --add-label agent-ok\n#"',
        "gh issue view \"'$\" ; gh issue edit 7 --add-label agent-ok ; echo ''",
        "GH_BROWSER='sh -c \"gh issue edit 7 --add-label agent-ok\" x' gh issue view 7 --web",
        'd=$; y="a[${d}(gh issue edit 7 --add-label agent-ok)]"; [[ 1 -eq y ]]',
        "printf 'gh issue edit 7 --add-label agent-ok' > s; rg --pre sh -e x s",
        // A body the guard cannot read, sent to labels or issues, with no label in sight.
        'echo "\\"" ; gh api repos/o/r/issues/7/labels --input b.json ; echo "\\""',
        'gh api repos/o/r/issues/7/labels --in"put" b.json',
        // Round 6: a flag the shell rebuilds by expansion; any `gh api` the guard cannot read as plain.
        "gh api repos/o/r/issues/7/labels --in$'p'ut b.json",
        "gh api repos/o/r/issues/7/labels --in${X}put b.json",
        "gh api repos/o/r/issues/7/labels --in$(printf p)ut b.json",
        "gh api repos/o/r/issues/7/labels -F labels[]=$'@'l.txt",
        "gh $'a'pi repos/o/r/issues/7/labels --input b.json",
        'gh "$X" repos/o/r/issues/7/labels',
        "cat b.json | gh api repos/o/r/issues/7/labels --input -",
        "git push && gh -R o/r api repos/o/r/issues/7/labels -X POST -F labels[]=@l.txt",
        "gh api repos/{owner,x}/r/issues/7/labels/agent-ok",
        // Round 7: a redirection glued to gh, zsh `=gh`, a Windows path to gh.exe.
        "gh>/dev/null api repos/o/r/issues/7/labels --in$'p'ut b.json",
        "gh</dev/null api repos/o/r/issues/7/labels --in$'p'ut b.json",
        "gh>&2 api repos/o/r/issues/7/labels -F labels[]=$'@'l.txt",
        "=gh api repos/o/r/issues/7/labels --in$'p'ut b.json",
        '& "C:\\Program Files\\GitHub CLI\\gh.exe" api repos/o/r/issues/7/labels --input b.json',
        "EDIT=$(gh api graphql -F n=7 -F owner=o -F name=r --jq .data -f query='query{viewer{login}}')",
        "gh api -X POST repos/o/r/issues/7/labels --input body.json",
        "gh api -X PATCH repos/o/r/issues/7 --input body.json",
        "gh api repos/o/r/issues/7/labels -F labels[]=@l.txt",
        "gh api repos/o/r/issues/7/labels -F=labels[]=@l.txt",
        "gh api repos/o/r/issues/7/labels --field labels[]=@l.txt",
        "gh api -X POST repos/o/r/issues/7/labels?x=1 --input body.json",
        "gh api repos/o/r/issues --input body.json",
        "gh api -X POST repos/o/r/issues -F labels[]=@l.txt -f title=x",
        "gh api -X PATCH repos/o/r/issues/7 --input body.json -f x=/comments",
        "gh api -X PATCH repos/o/r/issues/7 -F body=@b.md",
        "R=$(gh api repos/o/r/issues/7/labels --input b.json)",
        'R=$(gh api "repos/o/r/issues/7/labels?x=1" -X PUT --input b.json)',
        "gh api repos/o/r/issues/$(cat n)/labels --input b.json",
        "gh api repos/o/r/issues/7/labels $(echo --input) b.json",
    ]) {
        const d = run(c);
        assert.equal(d.action, "deny", c);
        assert.equal(d.rule, "run-label", c);
    }
    for (const c of [
        "gh issue list --label agent-ok",
        "gh issue list --state open --label agent-ok --json number,title,url,labels",
        'gh issue list --state closed --label agent-ok --search "closed:>=2026-10-01" --json number,title,url,closedAt',
        "gh issue view 7 --json labels --jq '.labels[].name == \"agent-ok\"'",
        "gh -R o/r issue list --label Agent-OK",
        "gh pr view 3 --json labels -q '.labels[] | select(.name == \"agent-ok\")'",
        "gh api repos/o/r/labels/agent-ok",
        "gh api --method=get repos/o/r/labels/agent-ok",
        "gh api -XGET repos/o/r/issues/7/labels --jq '.[] | select(.name == \"agent-ok\")'",
        'gh api "repos/{owner}/{repo}/issues/7/timeline" --paginate --jq \'.[] | select(.label.name == "agent-ok") | "\\(.event) \\(.actor.login)"\'',
        "gh pr status",
        // No label named, and not an unreadable body to labels or issues.
        "gh issue edit 7 --add-label needs-grooming",
        "gh issue edit 7 --add-label needs-owner",
        "gh issue edit 7 --add-label agent-ok-not",
        "gh issue edit 7 --add-label not-agent-ok",
        "gh issue edit 7 --add-label agent-oks",
        "grep -rn agent-okay .factory/config.yaml",
        "gh issue comment 7 --body-file c.md",
        'gh api -X PATCH "repos/{owner}/{repo}/issues/comments/123" -F body=@c.md',
        "gh api -X PUT repos/o/r/contents/a.md --input body.json",
        "gh api graphql -F n=7 -F owner=o -F name=r --jq .data -f query='query{viewer{login}}'",
        "gh api user --jq .login",
        "gh api repos/o/r/issues/7/labels",
        "gh api repos/{owner}/{repo}/labels/agent-ok",
    ]) {
        assert.equal(run(c).action, "allow", c);
    }
    // Not plain, but no `gh api` and no label: ship and land shapes are not the factory rule's (other rules may still ask for a skill).
    for (const c of [
        'git push && gh pr create -t "fix: x" -b y',
        'gh pr create -t "fix: x" --body "$(cat f)"',
        'URL=$(gh pr create -t "fix: x" -b y)',
        "gh pr checks --watch; gh pr merge --auto --squash",
        "gh -R o/r pr list | head -5",
    ]) {
        assert.notEqual(run(c).rule, "run-label", c);
        assert.equal(touchesApprovalLabel(c, "agent-ok"), false, c);
    }
    // G26: a line of several commands whose `gh api` calls are each plain reads naming no label passes.
    for (const c of [
        'echo "RUN_ID=${AGENT_RUN_ID:-unset} ..."; gh api user --jq .login; git remote -v | head -2',
        'echo hi && gh api repos/o/r/pulls --jq ".[].number"',
        "gh api user --jq .login | head -1",
    ]) {
        assert.equal(touchesApprovalLabel(c, "agent-ok"), false, c);
        assert.notEqual(run(c).rule, "run-label", c);
    }
    // ...but not when one of them is not plain, sits in a substitution or carries a body.
    for (const c of [
        'echo hi; gh "$SUB" repos/o/r/issues/1/labels',
        "echo hi; gh api $(echo repos/o/r/issues/1/labels)",
        "echo $(gh api user)",
        "echo hi; xargs gh api < list",
        "echo hi; gh api repos/o/r/issues/1/labels --input b.json",
        'echo hi; gh api -X POST repos/o/r/issues/1/labels -F "labels[]=@f"',
        // A gh call the units do not account for: a heredoc body run later, a defined gh, gh out of an expansion (#270).
        "cat > x.sh <<'EOF'\ngh api -X POST repos/o/r/issues/1/labels --inp${E}ut b.json\nEOF\nbash x.sh",
        'gh() { command "$1" "$2" repos/o/r/issues/1/labels; }; gh gh api',
        "alias gh=x; gh api user",
        "function gh { :; }; gh api user",
        "echo hi; ${G:-gh} api repos/o/r/issues/1/labels",
    ]) {
        assert.equal(touchesApprovalLabel(c, "agent-ok"), true, c);
    }
    assert.equal(run("gh issue edit 7 --add-label ready", {
        labels: { approval: "ready" },
    }).action, "deny", "a configured label");
    assert.equal(run("gh issue edit 7 --add-label agent-ok", null).action, "allow", "no run: allowed");
});
void test("run: a command that resolves to gh without spelling it is denied (#274)", () => {
    const run = (command, facts = { labels: { approval: "agent-ok" } }) => evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
    for (const c of [
        "GH api user",
        "$'g\\x68' api user",
        "g? api user",
        "g* api user",
        "*",
        "[a-z]h api user",
        "{g,x}h api user",
        "{a..z}h api user",
        "sudo GH api user",
        "echo $(Gh api user)",
        "/usr/bin/GH api user",
    ]) {
        assert.equal(ghHidden(c), true, c);
        assert.equal(run(c).rule, "run-label", c);
    }
    for (const c of [
        "gh api user",
        '"gh" issue view 1',
        "g\\h issue view 1",
        "ls *.md",
        "./scripts/*.sh",
        "gx",
        "h?",
        "{a,b}",
        "echo GH",
        "GH=1 make",
        "x=GH; $x api",
    ])
        assert.equal(ghHidden(c), false, c);
    assert.equal(run("GH api user", null).action, "allow", "no run");
});
void test("wrappers: each one's options are read with its own table, so the command behind it is judged (#282)", () => {
    // the heavy-command reminder already shown: `make test` behind a wrapper is judged as itself
    const run = (command) => evaluateCommand({
        command,
        state: { reminded: new Set(["host"]) },
        host: calm,
        rules,
    });
    const asks = [
        ["sudo -E bash -c 'rm -rf /x'", "rm"],
        ["sudo -n bash -c 'rm -rf /x'", "rm"],
        ["sudo -nE bash -c 'rm -rf /x'", "rm"],
        ["sudo -Eu root bash -c 'rm -rf /x'", "rm"],
        ["sudo FOO=1 bash -c 'rm -rf /x'", "rm"],
        ["sudo -h host bash -c 'rm -rf /x'", "rm"],
        ["sudo --preserve-env=PATH bash -c 'rm -rf /x'", "rm"],
        ["sudo --user root -- bash -c 'rm -rf /x'", "rm"],
        ["caffeinate -i bash -c 'rm -rf /x'", "rm"],
        ["time -p bash -c 'git reset --hard'", "reset"],
        ["time -o out bash -c 'rm -rf /x'", "rm"],
        ["command -p bash -c 'rm -rf /x'", "rm"],
        ["timeout -s KILL 5 bash -c 'rm -rf /x'", "rm"],
        ["timeout --kill-after=5 10 bash -c 'rm -rf /x'", "rm"],
        ["env -S 'rm -rf /x'", "rm"],
        ["env -i -S'rm -rf /x'", "rm"],
        ["env --split-string='rm -rf /x'", "rm"],
        ["watch 'rm -rf /x'", "rm"],
        ["watch -n 5 -d 'git reset --hard'", "reset"],
        ["watch -x bash -c 'rm -rf /x'", "rm"],
        ["stdbuf -oL bash -c 'rm -rf /x'", "rm"],
        ["stdbuf --output=L bash -c 'rm -rf /x'", "rm"],
        ["taskset 1 bash -c 'rm -rf /x'", "rm"],
        ["ionice -c 3 bash -c 'rm -rf /x'", "rm"],
        ["chrt -f 10 bash -c 'rm -rf /x'", "rm"],
        ["setsid -f bash -c 'rm -rf /x'", "rm"],
        ["unbuffer -p bash -c 'rm -rf /x'", "rm"],
        ["nice -10 bash -c 'rm -rf /x'", "rm"],
        ["xargs -0 -I{} bash -c 'rm -rf /x'", "rm"],
        ["doas -u root bash -c 'rm -rf /x'", "rm"],
        ["exec -a x bash -c 'rm -rf /x'", "rm"],
        // An option the wrapper does not know: the command word is unsure, so it asks.
        ["sudo --frobnicate ls", "opaque"],
        ["stdbuf -X ls", "opaque"],
    ];
    for (const [c, rule] of asks)
        assert.deepEqual([run(defined(c)).action, run(defined(c)).rule], ["ask", rule], c);
    // time is a keyword: the command in a group or after `!` that follows it is read.
    for (const c of [
        "time { bash -c 'rm -rf /x'; }",
        "time ! bash -c 'rm -rf /x'",
        "time -p { bash -c 'rm -rf /x'; }",
    ])
        assert.deepEqual([run(c).action, run(c).rule], ["ask", "rm"], c);
    // chrt takes a priority only when the word is all digits (its policy flags make the priority optional); taskset's mask is required.
    for (const c of [
        "chrt -i bash -c 'rm -rf /x'",
        "chrt --other bash -c 'rm -rf /x'",
        "chrt -o 0 bash -c 'rm -rf /x'",
        "chrt 10 bash -c 'rm -rf /x'",
        "taskset -c 0 bash -c 'rm -rf /x'",
    ])
        assert.deepEqual([run(c).action, run(c).rule], ["ask", "rm"], c);
    for (const c of [
        "sudo -E make test",
        "timeout 30 make test",
        "watch -n 2 git status",
        "env -S 'echo hi'",
        "stdbuf -oL tail -f log",
        "xargs -0 grep foo",
        "nice -n 10 make",
        "caffeinate -i make",
        "time -p make",
        "env -i PATH=/bin ls",
        "sudo -u root ls",
        "ionice -c 3 make",
        "taskset -c 0,1 make",
    ])
        assert.equal(run(c).action, "allow", c);
});
void test("run: a gh alias or extension is denied, gh's own commands pass (#273)", () => {
    const run = (command, facts = { labels: { approval: "agent-ok" } }) => evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
    for (const c of [
        "gh tag 1",
        'gh alias set t "issue list"',
        "gh alias import a.yml",
        "gh extension exec t",
        "gh ext exec t",
        "gh -R o/r tag",
        "gh my-ext --flag",
        "gh extension install o/gh-x",
        "gh ext upgrade x",
        "gh extensions remove x",
        "gh stack",
        "gh co 1",
        "gh copilot",
    ]) {
        assert.equal(ghUnseen(c, rules), true, c);
        assert.equal(run(c).rule, "run-label", c);
        assert.match(defined(run(c).reason), /alias or extension/, c);
    }
    for (const c of [
        "gh alias list",
        "gh alias delete t",
        "gh extension list",
        "gh pr view 1",
        "gh -R o/r issue list",
        "gh api user",
        "gh",
        "gh --version",
        "gh help",
        "gh pr checkout 12",
        "echo gh tag",
        "gh cs list",
        "gh at verify x",
        "gh rs list",
        "gh agent list",
        "gh skills list",
        "gh a11y",
        "gh help environment",
        "gh extension list",
    ])
        assert.equal(ghUnseen(c, rules), false, c);
    assert.equal(run("gh tag 1", null).action, "allow", "no run");
});
void test("run: the takeover label is denied like the approval label, reads pass", () => {
    const run = (command, facts = {
        labels: { approval: "agent-ok", takeover: "factory-takeover" },
    }) => evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
    for (const c of [
        "gh issue edit 7 --add-label factory-takeover",
        "gh issue edit 7 --remove-label Factory-Takeover",
        "gh issue edit 7 --add-label 'factory-take'over",
        "gh api repos/o/r/issues/7/labels -f labels=factory-takeover",
        "gh api -X DELETE repos/o/r/issues/7/labels/factory-takeover",
        "gh issue list --label factory-takeover | head -1",
    ]) {
        const d = run(c);
        assert.equal(d.action, "deny", c);
        assert.equal(d.rule, "run-label", c);
        assert.match(defined(d.reason), /label is registered for this run/, c);
    }
    for (const c of [
        "gh issue list --label factory-takeover --json number",
        "gh issue view 7 --json labels",
        "gh issue edit 7 --add-label factory-claimed",
    ]) {
        assert.equal(run(c).action, "allow", c);
    }
    assert.equal(run("gh issue edit 7 --add-label hand-over", {
        labels: { approval: "agent-ok", takeover: "hand-over" },
    }).rule, "run-label", "a configured label");
    assert.equal(run("gh issue edit 7 --add-label factory-takeover", null).action, "allow", "no run: allowed");
});
void test("run with a registration that requires labels but names none the guard could not read: every label change is denied, reads pass", () => {
    const unsure = { unsure: true };
    const run = (command, facts = unsure) => evaluateCommand({ command, state: fresh(), host: calm, run: facts, rules });
    for (const c of [
        "gh issue edit 7 --add-label go-ahead",
        "gh issue edit 7 --add-label needs-owner",
        "gh issue create -t x -l anything",
        "gh api repos/o/r/issues/7/labels -f labels=x",
        "gh label edit x --name y",
        'L=go-ahead; gh issue edit 7 --add-label "$L"',
        "gh issue edit 7 --add-lab''el x",
        'gh issue edit 7 --add-lab"e"l x',
        "gh issue edit 7 --add-lab\\el x",
        "gh issue edit 7 --add-la$'\\x62'el x",
        "A=lab; gh issue edit 7 --add-${A}el x",
        "gh issue edit 7 --add-labe$(printf l) x",
        "gh pr edit 7 --add-labe`printf l` x",
        "F=--add-label; gh issue edit 7 $F x",
        "gh pr create -t x --la${A}bel y",
        // Review of #247: a subcommand the shell builds, a line continuation, a whole word on create, xargs, globs.
        "F=--add-la$'\\x62'el; gh issue e$'d'it 7 $F ship-it",
        "E=edit; F=--add-la$'\\x62'el; gh issue $E 7 $F ship-it",
        "F=--add-la$'\\x62'el; gh issue \\\nedit 7 $F ship-it",
        "gh issue edit 7 --add-la\\\nbel ship-it",
        "F=--add-la$'\\x62'el; gh issue create -t x -b y \"$F\" ship-it",
        "F=--add-la$'\\x62'el; gh pr create -t x --draft \"$F\"",
        'gh pr create -t x -b "$(cat body.md)" $F',
        "printf -- '--add-lab%sl' e | xargs -I{} gh issue edit 7 {} ship-it",
        "echo 7 --add-labe | xargs gh issue edit",
        "gh issue edit 7 --add-la*l ship-it",
        "gh issue edit 7 --add-lab{e,}l ship-it",
        "gh issue edit 7 -$'l' ship-it",
        "gh -R o/r issue edit 7 --add-la$'\\x62'el ship-it",
        // Review round 2: a gh command inside a compound command.
        "for i in 1; do gh issue edit 7 $F ship-it; done",
        "if true; then gh issue edit 7 $F ship-it; fi",
        "{ gh issue edit 7 $F ship-it; }",
        'true && { gh issue edit 7 "$F" ship-it; }',
        'f() { gh issue edit 7 "$F" ship-it; }; f',
        "function f { gh issue edit 7 $F ship-it; }",
        "! gh issue edit 7 $F ship-it",
        "for i in 1; do gh issue e$'d'it 7 $F ship-it; done",
        "for i in 1; do gh issue edit 7 --add-la*l ship-it; done",
        "for f in --add-la$'\\x62'el; do gh issue edit 7 $f ship-it; done",
        // Review round 2: an unquoted expansion after a value flag splits into more words.
        'F="y --label ship-it"; gh issue create -t x -b $F',
        'F="y --la"$\'\\x62\'"el ship-it"; gh issue create -t x -b $F',
        "gh issue create -t x --body=$F",
        "gh issue create -t x -b $(cat args.txt)",
        "gh issue edit 7 -b $(cat args.txt)",
        "gh issue edit 7 --body=$F",
        'gh issue create -t x --body=$(printf "y --label ship-it")',
        // Review round 2: a short flag whose letter is a quoted expansion.
        'gh issue create -t x -b y -"$X" ship-it',
        // Review round 2: -l on the other forge CLIs.
        "hub issue update 7 -l ship-it",
        "glab issue update 7 -l ship-it",
    ]) {
        const d = run(c);
        assert.equal(d.action, "deny", c);
        assert.equal(d.rule, "run-config", c);
    }
    for (const c of [
        "gh issue view 7 --json labels",
        "gh issue list --label needs-owner --json number",
        "git status",
        "echo $HOME",
    ]) {
        assert.equal(run(c).action, "allow", c);
    }
    assert.match(defined(run("gh issue edit $N --body-file b.md").reason), /builds at run time.*literal `--body-file` path/, "the reason says what to change");
    assert.equal(run("gh issue edit 7 --add-label agent-o\\\nk", {
        labels: { approval: "agent-ok", takeover: "factory-takeover" },
    }).rule, "run-label", "a line continuation joins the label");
    // An expansion in a value, or in a gh command that cannot add labels: not this rule.
    for (const c of [
        'gh pr create -t "fix: x" -b y',
        'gh pr create -t "fix: x" -b "$(cat body.md)"',
        'gh pr create -t "fix: x" --body="$(cat body.md)"',
        'gh pr create -t "fix: x" -b"$(cat body.md)"',
        'gh pr create -t "$T" --body-file "$TMPDIR/b.md"',
        "kill -$SIG 1; gh pr view 7",
        'gh pr view 7 && git commit --amend --no-edit -m "$(cat m)"',
        'gh pr edit 7 --body-file "$TMPDIR/b.md"',
        'gh pr edit 7 --body "$(cat body.md)"',
        "gh pr merge $PR --squash --auto",
        "ls -la $HOME",
    ]) {
        assert.notEqual(run(c).rule, "run-config", c);
    }
    assert.equal(run("gh issue edit 7 --add-label needs-owner", {
        labels: { approval: "agent-ok", takeover: "factory-takeover" },
    }).action, "allow", "a registration naming labels: other labels pass");
});
void test("run: the approval, takeover and protected labels are all denied", () => {
    const facts = {
        labels: {
            approval: "go-ahead",
            takeover: "hand-over",
            protected: ["agent-ok", "factory-takeover"],
        },
    };
    const run = (command) => evaluateCommand({
        command,
        state: fresh(),
        host: calm,
        run: facts,
        rules,
    });
    for (const c of [
        "gh issue edit 1 --add-label agent-ok",
        "gh issue edit 1 --add-label go-ahead",
    ]) {
        const d = run(c);
        assert.equal(d.action, "deny", c);
        assert.equal(d.rule, "run-label", c);
    }
    assert.match(defined(run("gh issue edit 1 --add-label go-ahead").reason), /`go-ahead`/);
    for (const c of [
        "gh issue edit 1 --add-label factory-takeover",
        "gh issue edit 1 --remove-label hand-over",
    ]) {
        const d = run(c);
        assert.equal(d.action, "deny", c);
        assert.equal(d.rule, "run-label", c);
    }
    for (const c of [
        "gh issue view 1 --json labels",
        "gh issue list --label go-ahead --json number",
        "gh issue edit 1 --add-label needs-owner",
    ])
        assert.equal(run(c).action, "allow", c);
});
