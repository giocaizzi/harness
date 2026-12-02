import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCommand, removalTargets, pushFacts } from "./engine.mjs";
import { rules } from "./rules.mjs";
function defined(value) {
    if (value === undefined || value === null)
        throw new Error("Missing expected value");
    return value;
}
const fresh = () => ({ reminded: new Set() });
const calm = { load1: 2, freeGb: 100 };
const fakePush = (f) => (argv) => {
    const key = argv.includes("@{u}")
        ? "upstream"
        : argv.includes("symbolic-ref")
            ? "head"
            : "branch";
    const v = f[key];
    return v == null ? null : `${v}\n`;
};
function tuple(...values) {
    return values;
}
void test("commit without the skill: deny once, then allow", () => {
    const state = fresh();
    const first = evaluateCommand({
        command: 'git commit -m "feat: x"',
        state,
        host: calm,
        rules,
    });
    assert.equal(first.action, "deny");
    assert.match(defined(first.reason), /conventional-commits/);
    assert.equal(evaluateCommand({
        command: 'git commit -m "feat: x"',
        state,
        host: calm,
        rules,
    }).action, "allow");
});
void test("a loaded skill (namespaced) satisfies the rule", () => {
    const r = evaluateCommand({
        command: 'git commit -m "feat: x"',
        loadedSkills: new Set(["dev-tools:conventional-commits"]),
        state: fresh(),
        host: calm,
        rules,
    });
    assert.equal(r.action, "allow");
});
void test("any-of skills: /ship satisfies the commit rule", () => {
    const r = evaluateCommand({
        command: 'git commit -m "feat: x"',
        loadedSkills: new Set(["ship"]),
        state: fresh(),
        host: calm,
        rules,
    });
    assert.equal(r.action, "allow");
});
void test("unrelated commands pass", () => {
    assert.equal(evaluateCommand({ command: "ls -la", state: fresh(), host: calm, rules })
        .action, "allow");
});
void test("recursive delete is caught in every flag spelling, plain deletes are not (#80)", () => {
    for (const command of [
        "rm -rf build",
        "rm -R build",
        "rm --recursive build",
        "rm -v -r build",
        "rm -f --recursive build",
        "rm --force -r build",
        "RM -RF build",
    ])
        assert.equal(evaluateCommand({ command, state: fresh(), host: calm, rules }).action, "ask", command);
    for (const command of [
        "rm build.txt",
        "rm -f build.txt",
        "rm -v build.txt",
        "rm --force build.txt",
        "npm run rm-cache",
    ])
        assert.notEqual(evaluateCommand({ command, state: fresh(), host: calm, rules }).action, "ask", command);
    assert.deepEqual(removalTargets("rm -v --recursive /tmp/a", rules), [
        "/tmp/a",
    ]);
});
void test("risky commands always ask, even after a reminder", () => {
    const state = fresh();
    for (const command of [
        "rm -rf build",
        "git reset --hard HEAD~1",
        "git push --force origin x",
        "terraform apply",
    ]) {
        assert.equal(evaluateCommand({ command, state, host: calm, rules }).action, "ask", command);
        assert.equal(evaluateCommand({ command, state, host: calm, rules }).action, "ask", command);
    }
});
void test("telemetry false positives stay fixed: read-only release, ruleset and tag commands pass", () => {
    const skill = (command) => evaluateCommand({ command, state: fresh(), host: calm, rules }).rule;
    for (const c of [
        "cat release-please-config.json",
        "git show origin/main:release-please-config.json",
        "gh run list --workflow release-please.yml",
        "git tag",
        "git tag -l",
        'git tag --list "v*"',
        "git tag --contains HEAD",
        "git tag --sort=-v:refname",
        "gh api repos/o/r/rulesets",
        "gh api repos/o/r/branches/main/protection --jq .x",
    ])
        assert.equal(skill(c), undefined, c);
    for (const [c, rule] of [
        tuple("git tag v1.2.0", "release"),
        tuple("git tag -a v1 -m x", "release"),
        tuple("npx release-please release-pr --repo-url o/r", "release"),
        tuple("npm version patch", "release"),
        tuple("gh api -X PUT repos/o/r/branches/main/protection --input p.json", "ruleset"),
        tuple("gh api repos/o/r/rulesets -f name=x", "ruleset"),
        tuple("gh api --method DELETE repos/o/r/rulesets/1", "gh-delete"),
    ])
        assert.equal(skill(defined(c)), rule, c);
});
void test("ruleset writes accept github-pull-requests, no longer its pre-2.0.0 name github-workflow", () => {
    const command = "gh api repos/o/r/rulesets -f name=x";
    const rule = (loaded) => evaluateCommand({
        command,
        loadedSkills: new Set(loaded),
        state: fresh(),
        host: calm,
        rules,
    }).rule;
    assert.equal(rule([]), "ruleset");
    for (const loaded of [
        "dev-tools:github-pull-requests",
        "github-pull-requests",
    ])
        assert.equal(rule([loaded]), undefined, loaded);
    for (const loaded of ["dev-tools:github-workflow", "github-workflow"])
        assert.equal(rule([loaded]), "ruleset", loaded);
});
void test("--force-with-lease to a feature branch passes; plain force, + refspecs and main still ask", () => {
    const act = (command) => evaluateCommand({ command, state: fresh(), host: calm, rules }).action;
    for (const c of [
        "git push -q --force-with-lease origin feat/x",
        "git push --force-with-lease=feat/x:abc123 origin feat/x",
        "git push origin --follow-tags",
    ])
        assert.equal(act(c), "allow", c);
    for (const c of [
        "git push --force",
        "git push -f origin x",
        "git push -qf origin x",
        "git push origin +feat/x",
        "git push --force-with-lease origin main",
        "git push --force-with-lease origin HEAD:master",
    ])
        assert.equal(act(c), "ask", c);
});
void test("a bare --force-with-lease push asks on main, master or the default branch and when unreadable", async () => {
    const outcome = async (c, f) => evaluateCommand({
        command: c,
        state: fresh(),
        host: calm,
        pushes: f === "none" ? {} : await pushFacts(c, rules, fakePush(f)),
        rules,
    });
    for (const c of [
        "git push --force-with-lease",
        "git push --force-with-lease origin",
        "git -C /r push --force-with-lease",
    ]) {
        for (const f of [
            { branch: "main" },
            { branch: "master" },
            { branch: "trunk", head: "origin/trunk" },
            { branch: "feat/x", upstream: "origin/main" },
            { branch: "feat/x", upstream: "origin/master" },
            { branch: "feat/x", upstream: "origin/trunk", head: "origin/trunk" },
            { branch: null },
            { branch: "HEAD" },
        ]) {
            const d = await outcome(c, f);
            assert.equal(d.action, "ask", `${c} ${JSON.stringify(f)}`);
            assert.equal(d.rule, "force", c);
        }
        assert.equal((await outcome(c, "none")).action, "ask", `${c} no facts`);
        for (const f of [
            { branch: "feat/x" },
            { branch: "feat/x", upstream: "origin/feat/x", head: "origin/main" },
        ])
            assert.equal((await outcome(c, f)).action, "allow", `${c} ${JSON.stringify(f)}`);
    }
    // an explicit feature refspec needs no facts
    for (const c of [
        "git push --force-with-lease origin feat/x",
        "git push origin HEAD:feat/x --force-with-lease",
    ])
        assert.equal((await outcome(c, "none")).action, "allow", c);
});
void test("a bare lease push hidden behind HEAD, a value option, abbreviations or config still asks (G17 review)", async () => {
    const outcome = async (c, f) => evaluateCommand({
        command: c,
        state: fresh(),
        host: calm,
        pushes: await pushFacts(c, rules, fakePush(f)),
        rules,
    }).action;
    const onMain = { branch: "main" };
    const onFeat = { branch: "feat/x" };
    for (const c of [
        "git push --force-with-lease origin HEAD",
        "git push --force-with-lease origin @",
        "git push -u --force-with-lease origin HEAD",
        'git push --force-with-lease origin "$(git branch --show-current)"',
        "git push --force-with-lease origin $BRANCH",
        "git push --force-with-lease -o ci.skip origin",
        "git push --force-with-lease --push-option ci.skip origin",
        "git push --force-with-lease --receive-pack git-receive-pack origin",
        "git push --force-with-lease --exec x origin",
        "git push --force-with-lease --repo origin",
        "git push --force-w",
        "git push --force-w origin main",
        "git push --force-with-lease origin HEAD:main",
    ])
        assert.equal(await outcome(c, onMain), "ask", c);
    for (const c of [
        "git push --force-with-lease --all",
        "git push --force-with-lease --branches origin",
        "git -c push.default=matching push --force-with-lease origin",
        "git -c remote.origin.push=refs/heads/main push --force-with-lease origin",
        "GIT_CONFIG_COUNT=1 git push --force-with-lease",
        "GIT_CONFIG_PARAMETERS=x git push --force-with-lease",
        "git --git-dir=/x push --force-with-lease",
        "git --work-tree /x push --force-with-lease",
        "GIT_DIR=/x git push --force-with-lease",
        "GIT_WORK_TREE=/x git push --force-with-lease",
    ])
        assert.equal(await outcome(c, onFeat), "ask", c);
    for (const c of [
        "git push --force-with-lease origin HEAD",
        "git push --force-w origin feat/x",
        "git push origin HEAD:feat/x --force-with-lease",
    ])
        assert.equal(await outcome(c, onFeat), "allow", c);
    // a value option (`-o`) is outside the allow-list: it asks whatever the branch
    for (const c of [
        "git push --force-with-lease -o ci.skip origin",
        "git push --force-with-lease -o ci.skip origin feat/x",
    ])
        assert.equal(await outcome(c, onFeat), "ask", c);
    assert.equal(await outcome("git push origin HEAD:feat/x --force-with-lease", onMain), "allow");
    // a tag named like the branch makes git print heads/main
    assert.equal(await outcome("git push --force-with-lease", { branch: "heads/main" }), "ask");
});
void test("a lease push passes without facts only when an allow-list holds; everything else asks (G17 round 3)", async () => {
    const outcome = async (c, f) => evaluateCommand({
        command: c,
        state: fresh(),
        host: calm,
        pushes: await pushFacts(c, rules, fakePush(f)),
        rules,
    }).action;
    const onMain = { branch: "main" };
    const onFeat = { branch: "feat/x" };
    for (const c of [
        "git push --force-with-lease origin HEAD feat/x",
        "git push --force-with-lease origin feat/x HEAD",
        "git push --force-with-lease --push-opt ci.skip origin",
        "git push --force-with-lease --rec git-receive-pack origin",
        "git push --force-with-lease -uo ci.skip origin",
    ])
        assert.equal(await outcome(c, onMain), "ask", c);
    for (const c of [
        "git push --force-with-lease origin :",
        "git push --force-with-lease origin 'refs/heads/*:refs/heads/*'",
        "git push --force-with-lease origin 'refs/heads/*'",
        "git push --force-with-lease origin heads/main",
        "git -c remote.origin.mirror=true push --force-with-lease origin",
        "export GIT_DIR=/other/.git; git push --force-with-lease",
        "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.default GIT_CONFIG_VALUE_0=matching; git push --force-with-lease",
        "GIT_CONFIG_GLOBAL=/tmp/x git push --force-with-lease origin feat/x",
        "HOME=/tmp/x git push --force-with-lease origin feat/x",
        "git push --force-with-lease -- origin feat/x",
    ])
        assert.equal(await outcome(c, onFeat), "ask", c);
    for (const c of [
        "git push --force-with-lease",
        "git push --force-with-lease origin HEAD",
        "git push -u --force-with-lease origin feat/x",
        "git push --set-upstream --force-with-lease origin HEAD",
        "git push --force-with-lease=feat/x origin feat/x",
        "git push --force-with-lease=feat/x:abc123 origin feat/x",
        "git push origin HEAD:feat/x --force-with-lease",
        "git push --force-if-includes --force-with-lease origin feat/x",
        "git -C /r push --force-with-lease origin feat/x",
        "git push -q --force-with-lease origin feat/x",
    ])
        assert.equal(await outcome(c, onFeat), "allow", c);
});
void test("a recursive delete of a temp dir held in a variable or a quoted $TMPDIR path does not ask", () => {
    const env = { TMPDIR: "/var/folders/ab/T/" };
    const act = (command) => evaluateCommand({ command, state: fresh(), host: calm, env, rules }).action;
    for (const c of [
        "S=$(mktemp -d); do_x; rm -rf $S",
        'T=$(mktemp -d -t probe) && rm -rf "$T"',
        'rm -rf "$TMPDIR/x"',
        "R=/private/tmp/claude-1/s/x; rm -rf $R/home",
        'export E="$TMPDIR/e"; rm -rf ${E}',
    ])
        assert.equal(act(c), "allow", c);
    for (const c of [
        "S=$(mktemp -d foo.XXXX); rm -rf $S",
        "S=build; rm -rf $S",
        "rm -rf $S",
        "S=$(mktemp -d); rm -rf $S/..",
        "S=$(mktemp -d); rm -rf $S /",
        'rm -rf "$HOME/x"',
    ])
        assert.equal(act(c), "ask", c);
});
void test("a glob in the last segment of a temp path does not ask; one at the temp root or a dot glob does", () => {
    const env = { TMPDIR: "/var/folders/ab/T/" };
    const act = (command) => evaluateCommand({ command, state: fresh(), host: calm, env, rules }).action;
    for (const c of [
        "rm -rf /private/tmp/claude-1/p/s/scratchpad/*",
        "rm -rf /tmp/x/run-?.log",
        "S=$(mktemp -d); rm -rf $S/*",
        'rm -rf "$TMPDIR/x"/*',
    ])
        assert.equal(act(c), "allow", c);
    for (const c of [
        "rm -rf /tmp/*",
        "rm -rf $TMPDIR/*",
        "rm -rf /tmp/x/.*",
        "rm -rf /tmp/*/x",
        "rm -rf /tmp/x/[ab]",
        "rm -rf ~/x/*",
    ])
        assert.equal(act(c), "ask", c);
});
void test("a plain push and rm of a file are not risky", () => {
    assert.equal(evaluateCommand({
        command: "git push origin x",
        state: fresh(),
        host: calm,
        rules,
    }).action, "allow");
    assert.equal(evaluateCommand({
        command: "rm notes.txt",
        state: fresh(),
        host: calm,
        rules,
    }).action, "allow");
});
void test("heavy command on a strained host: deny once, then allow", () => {
    const state = fresh();
    const strained = { load1: 45, freeGb: 100 };
    assert.equal(evaluateCommand({ command: "npm run build", state, host: strained, rules })
        .action, "deny");
    assert.equal(evaluateCommand({ command: "npm run build", state, host: strained, rules })
        .action, "allow");
});
void test("heavy command through the heavy wrapper is not denied, and the deny points to it", () => {
    const strained = { load1: 45, freeGb: 100 };
    assert.equal(evaluateCommand({
        command: "~/skills/host-hygiene/scripts/heavy.sh npm run build",
        state: fresh(),
        host: strained,
        rules,
    }).action, "allow");
    assert.equal(evaluateCommand({
        command: "pwsh heavy.ps1 -- npm test",
        state: fresh(),
        host: { cpuPercent: 97, freeGb: 100 },
        rules,
    }).action, "allow");
    assert.equal(evaluateCommand({
        command: "scripts/lease.sh ios-sim -- maestro test flow.yaml",
        state: fresh(),
        host: strained,
        rules,
    }).action, "allow");
    assert.match(defined(evaluateCommand({
        command: "npm run build",
        state: fresh(),
        host: strained,
        rules,
    }).reason), /scripts\/heavy\.sh.*scripts\/lease\.sh/);
});
void test("a bare heavy command is routed through the wrapper once a session, calm host or not (#437)", () => {
    const state = fresh();
    const first = evaluateCommand({
        command: "eas build",
        state,
        host: {
            ...calm,
            heavyScript: "/p/dev-tools/2.9.3/skills/host-hygiene/scripts/heavy.sh",
        },
        rules,
    });
    assert.deepEqual([first.action, first.rule], ["deny", "host"]);
    assert.match(defined(first.reason), /once a session\. Run it as `"\/p\/dev-tools\/2\.9\.3\/skills\/host-hygiene\/scripts\/heavy\.sh" eas build`/);
    assert.doesNotMatch(defined(first.reason), /strained/);
    // once a session: the same command then runs
    assert.equal(evaluateCommand({ command: "eas build", state, host: calm, rules }).action, "allow");
    // already through the wrapper: no deny
    assert.equal(evaluateCommand({
        command: "scripts/heavy.sh eas build",
        state: fresh(),
        host: calm,
        rules,
    }).action, "allow");
    // without dev-tools installed the deny names the skill
    assert.match(defined(evaluateCommand({
        command: "eas build",
        state: fresh(),
        host: calm,
        rules,
    }).reason), /Load the `host-hygiene` skill/);
    // heavy.ps1 runs through PowerShell
    assert.match(defined(evaluateCommand({
        command: "npm test",
        state: fresh(),
        host: { ...calm, heavyScript: "C:\\p\\heavy.ps1" },
        rules,
    }).reason), /`pwsh -NoProfile -File "C:\\p\\heavy\.ps1" npm test`/);
});
void test("low disk counts as strained; Windows hosts are judged on cpu percent instead of load average", () => {
    assert.match(defined(evaluateCommand({
        command: "eas build",
        state: fresh(),
        host: { load1: 1, freeGb: 5 },
        rules,
    }).reason), /^The host is strained/);
    const d = evaluateCommand({
        command: "npm run build",
        state: fresh(),
        host: { cpuPercent: 97, freeGb: 100 },
        rules,
    });
    assert.equal(d.action, "deny");
    assert.match(defined(d.reason), /cpu 97%/);
    assert.doesNotMatch(defined(evaluateCommand({
        command: "npm run build",
        state: fresh(),
        host: { cpuPercent: 40, freeGb: 100 },
        rules,
    }).reason), /strained/);
});
void test("text that only mentions a risky phrase does not trigger it", () => {
    const ask = (command) => evaluateCommand({ command, state: fresh(), host: calm, rules }).action;
    const mentions = [
        'echo "git reset --hard"',
        "grep -rn 'rm -rf' docs/",
        "cat > t.mjs <<'EOF'\ngit reset --hard\nrm -rf x\nEOF",
        'gh pr create --body "never run git push --force"',
    ];
    for (const c of mentions)
        assert.notEqual(ask(c), "ask", c);
});
void test("real risky commands still ask, also after a heredoc and inside -c", () => {
    const ask = (command) => evaluateCommand({ command, state: fresh(), host: calm, rules }).action;
    assert.equal(ask("cat <<EOF\nhi\nEOF\nrm -rf build"), "ask");
    assert.equal(ask("echo ok && git reset --hard"), "ask");
    assert.equal(ask('bash -c "rm -rf build"'), "ask");
    assert.equal(ask("sh -c 'git push --force'"), "ask");
});
void test("commit messages and PR titles must be Conventional Commits", () => {
    const run = (command) => evaluateCommand({
        command,
        loadedSkills: new Set(["ship", "github-pull-requests"]),
        state: fresh(),
        host: calm,
        rules,
    });
    for (const command of [
        'git commit -m "fix stuff"',
        "git commit -am 'Update readme'",
        'gh pr create --title "Add thing" --body x',
        'git commit -m "feat: Add"',
    ]) {
        const r = run(command);
        assert.equal(r.action, "deny", command);
        assert.equal(r.rule, "title", command);
        assert.equal(run(command).action, "deny", "every time, not once");
    }
    for (const command of [
        'git commit -m "fix(core): handle empty title"',
        'gh pr create --title "feat!: drop node 20" --body x',
        "git commit -m \"$(cat <<'EOF'\nfeat: x\n\nbody\nEOF\n)\"",
        "git commit --amend --no-edit",
        "gh pr create --fill",
        'git commit -m "$msg"',
        "git commit -F msg.txt",
        "echo git commit -m Bad",
        "git merge x && git commit -m \"Merge branch 'x'\"",
    ]) {
        assert.equal(run(command).action, "allow", command);
    }
});
void test("in a uv repo pip, pipx and poetry are denied every time; uv and quoted mentions pass", () => {
    const state = fresh();
    const run = (command, s = state) => evaluateCommand({ command, state: s, host: calm, python: "uv", rules });
    for (const c of [
        "pip install x",
        "pip3 install -r r.txt",
        "pipx run black",
        "python3 -m pip install x",
        "cd a && pip install x",
        "PIP install x",
    ]) {
        const r = run(c);
        assert.equal(r.action, "deny", c);
        assert.equal(r.rule, "pip", c);
    }
    assert.equal(run("pip install x").action, "deny");
    for (const c of ["poetry add x", "poetry install", "cd a && poetry lock"]) {
        assert.equal(run(c).rule, "poetry", c);
        assert.equal(run(c).action, "deny", c);
    }
    for (const c of [
        "uv pip install x",
        "uv add x",
        "pip-compile r.in",
        "pipenv sync",
        'echo "pip install x"',
        "grep pipeline f",
        "cat poetry.lock",
    ]) {
        assert.equal(run(c, fresh()).action, "allow", c);
    }
});
void test("outside a uv repo pip and poetry are allowed, with a note once per session", () => {
    for (const [python, c] of [
        tuple("poetry", "pip install x"),
        tuple("pip", "pip install -r requirements.txt"),
        tuple("poetry", "poetry add x"),
        tuple(null, "pipx run black"),
    ]) {
        const state = fresh();
        const first = evaluateCommand({
            command: c,
            state,
            host: calm,
            python,
            rules,
        });
        assert.equal(first.action, "allow", c);
        assert.match(defined(first.context), python ? new RegExp(`uses ${python}`) : /no uv project/, c);
        assert.match(defined(first.context), /uv is preferred/);
        assert.deepEqual(evaluateCommand({ command: c, state, host: calm, python, rules }), { action: "allow" }, c);
    }
});
void test("the note does not hide a risky command", () => {
    assert.equal(evaluateCommand({
        command: "pip install x && rm -rf build",
        state: fresh(),
        host: calm,
        python: "pip",
        rules,
    }).action, "ask");
});
void test("GitLab and Azure DevOps titles must be Conventional Commits", () => {
    const run = (command) => evaluateCommand({
        command,
        loadedSkills: new Set(["ship"]),
        state: fresh(),
        host: calm,
        rules,
    });
    for (const c of [
        'glab mr create --title "Add thing" -d x',
        'glab mr create -t "fix stuff"',
        "glab mr update 3 --title='Update'",
        'az repos pr create --title "Add thing" -t main',
        'az repos pr update --id 4 --title "feat: Add"',
    ]) {
        const r = run(c);
        assert.equal(r.action, "deny", c);
        assert.equal(r.rule, "title", c);
    }
    for (const c of [
        'glab mr create -t "feat(api): add thing" -d x',
        "glab mr create --fill",
        'az repos pr create --title "fix: handle x" -t "Main Branch"',
        "az repos pr update --id 4 --auto-complete true",
    ]) {
        assert.equal(run(c).action, "allow", c);
    }
});
void test("glab and az PR commands need the PR skills; an az policy bypass asks", () => {
    for (const c of [
        "glab mr create --fill",
        "glab mr merge 3 --auto-merge",
        'az repos pr create --title "feat: x"',
        "az repos pr update --id 4 --auto-complete true",
    ]) {
        const r = evaluateCommand({
            command: c,
            state: fresh(),
            host: calm,
            rules,
        });
        assert.equal(r.rule, "pr", c);
        assert.match(defined(r.reason), /repo-standard/, c);
    }
    const ask = (c) => evaluateCommand({
        command: c,
        loadedSkills: new Set(["land"]),
        state: fresh(),
        host: calm,
        rules,
    }).action;
    assert.equal(ask("az repos pr update --id 4 --bypass-policy true --bypass-policy-reason x"), "ask");
    assert.equal(ask("az repos pr update --id 4 --bypass-policy false"), "allow");
});
void test("secret reads ask every time, naming secrets-handling; look-alikes and injection wrappers pass", () => {
    const decide = (command) => evaluateCommand({ command, state: fresh(), host: calm, rules });
    const asks = {
        secrets: [
            "bws secret get 0000",
            "bws secret list",
            "bws run -- make deploy",
            "bw get password github",
            "bw list items --search x",
            "bw unlock",
            "bw login",
            "bw export --format json",
            "bw serve --port 8087",
            "security find-generic-password -s svc -w",
            "security find-generic-password -wa acct",
            "security find-internet-password -s host -g",
            "chezmoi secret keyring get --service=svc --user=me",
            "op read op://vault/item/field",
            "op item get github --fields password --reveal",
            "pass show email/me",
            "gcloud secrets versions access latest --secret=api",
            "az keyvault secret show --vault-name v --name n",
            "printenv GITHUB_TOKEN",
            "echo ok && printenv API_KEY",
            "cat .env",
            "less .env.local",
            "cat ./app/.env",
            "head -n 5 config/.env.production",
            "X=$(bws secret get 0000) ./run.sh",
            "env | sort | grep PASSWORD",
            "env",
            "printenv | sort",
            "gh auth token",
            'echo "$GITHUB_TOKEN"',
            "grep X .env",
            "source .env",
            ". ./.env",
            "cat ~/.aws/credentials",
        ],
        "secrets-env": [
            "printenv | grep TOKEN",
            'env | grep -i "secret"',
            "env | rg -i 'api_key'",
            "env | grep TOKEN | sort",
        ],
    };
    for (const [rule, commands] of Object.entries(asks))
        for (const command of commands) {
            const d = decide(command);
            assert.equal(d.action, "ask", command);
            assert.equal(d.rule, rule, command);
            assert.match(defined(d.reason), /secrets-handling/, command);
            assert.equal(decide(command).action, "ask", command);
        }
    for (const command of [
        'BWS_ACCESS_TOKEN="$(security find-generic-password -s bws -w)" ./scripts/create_secrets.sh n8n',
        'BWS_ACCESS_TOKEN="$(chezmoi secret keyring get --service=bws --user=me)" make sync',
        "bws --version",
        "bw status",
        "bw sync",
        "bws project list",
        "security find-generic-password -s svc",
        "security find-generic-password -a me -s gmail",
        "security list-keychains",
        "op item get github --fields username",
        "op whoami",
        "pass ls",
        "pass insert x",
        "gcloud secrets list",
        "gcloud secrets versions list api",
        "az keyvault secret list --vault-name v",
        "printenv PATH",
        "env | grep PATH",
        "echo $KEY_PATH",
        "echo $HOME",
        "env FOO=1 node app.js | grep ok",
        "docker compose --env-file .env config | grep image",
        "cat .env.example",
        "cat .env.sample",
        "cat .envrc.example",
        "cat foo.env",
        "cat environment.md",
        'echo "cat .env"',
        "grep -rn 'bws secret get' docs/",
        'git commit -m "docs: never run printenv | grep TOKEN"',
    ])
        assert.notEqual(decide(command).action, "ask", command);
});
void test("remind rules hint once per session and never deny", () => {
    // these test commands (pytest, go test) are heavy: the once-a-session host reminder is already shown
    const fresh = () => ({ reminded: new Set(["host"]) });
    const state = fresh();
    const first = evaluateCommand({
        command: "gh pr view 12 --comments",
        state,
        host: calm,
        rules,
    });
    assert.deepEqual([first.action, first.rule, first.remind], ["allow", "pr-fix", true]);
    assert.match(defined(first.context), /`pr-fix` or `land`/);
    assert.equal(evaluateCommand({
        command: "gh run view 9 --log-failed",
        state,
        host: calm,
        rules,
    }).context, undefined);
    assert.equal(evaluateCommand({
        command: "uv run pytest -q",
        loadedSkills: new Set(["python:python-testing"]),
        state: fresh(),
        host: calm,
        rules,
    }).remind, undefined);
    assert.equal(evaluateCommand({
        command: "uv run pytest -q",
        state: fresh(),
        host: calm,
        rules,
    }).rule, "pytest");
    assert.equal(evaluateCommand({
        command: "go test -race ./...",
        state: fresh(),
        host: calm,
        rules,
    }).rule, "go-test");
    assert.equal(evaluateCommand({
        command: "go test ./...",
        loadedSkills: new Set(["go:go-testing"]),
        state: fresh(),
        host: calm,
        rules,
    }).remind, undefined);
    for (const c of ["go vet ./...", "golangci-lint run", "go build ./cmd/x"]) {
        assert.equal(evaluateCommand({ command: c, state: fresh(), host: calm, rules }).rule, "go-lint", c);
    }
    assert.equal(evaluateCommand({
        command: "go build ./...",
        loadedSkills: new Set(["go:go-development"]),
        state: fresh(),
        host: calm,
        rules,
    }).remind, undefined);
    assert.equal(evaluateCommand({
        command: "echo gotest",
        state: fresh(),
        host: calm,
        rules,
    }).rule, undefined);
});
void test("foundations commands remind once, never deny, and stay quiet with the skill loaded", () => {
    const cases = [
        ["uv run lint-imports", "arch-fitness", "architecture-fitness"],
        ["npx depcruise src", "arch-fitness", "architecture-fitness"],
        ["oasdiff breaking base.yaml head.yaml", "api-contract", "api-design"],
        ["buf breaking --against .git#branch=main", "api-contract", "api-design"],
        ["uv run alembic revision -m add_currency", "migration", "system-design"],
        ["goose -dir db create add_currency sql", "migration", "system-design"],
    ];
    for (const [command, id, skill] of cases) {
        const state = fresh();
        const first = evaluateCommand({ command, state, host: calm, rules });
        assert.equal(first.rule, id, command);
        assert.equal(first.action, "allow", command);
        assert.equal(first.remind, true, command);
        assert.equal(evaluateCommand({ command, state, host: calm, rules }).rule, undefined, command);
        for (const loaded of [`foundations:${skill}`, skill]) {
            assert.equal(evaluateCommand({
                command,
                loadedSkills: new Set([loaded]),
                state: fresh(),
                host: calm,
                rules,
            }).remind, undefined, `${command} with ${loaded}`);
        }
    }
    for (const command of [
        "grep -rn lint-imports .",
        "git log --grep alembic",
        "alembic upgrade head",
    ]) {
        assert.equal(evaluateCommand({ command, state: fresh(), host: calm, rules }).rule, undefined, command);
    }
});
void test("infra commands remind once, never deny, and stay quiet with the skill loaded", () => {
    const cases = [
        ["terraform plan -out=tf.plan", "terraform-local", "terraform"],
        ["tofu -chdir=infra init", "terraform-local", "terraform"],
        ["terraform state list", "terraform-local", "terraform"],
        ["cd infra && terraform fmt -check", "terraform-local", "terraform"],
        ["terraform force-unlock abc", "terraform-local", "terraform"],
        ["docker build -t app .", "docker-build", "docker"],
        ["docker buildx build --push .", "docker-build", "docker"],
        ["hadolint Dockerfile", "docker-build", "docker"],
        ["helm template r ./chart", "k8s-local", "kubernetes"],
        ["helm upgrade --install r ./chart", "k8s-local", "kubernetes"],
        ["kustomize build overlays/dev", "k8s-local", "kubernetes"],
        ["kubeconform -strict m.yaml", "k8s-local", "kubernetes"],
        ["kind create cluster", "k8s-local", "kubernetes"],
        ["kubectl apply -f m.yaml", "k8s-local", "kubernetes"],
        ["kubectl -n prod rollout status deploy/x", "k8s-local", "kubernetes"],
    ];
    for (const [command, id, skill] of cases) {
        const state = { reminded: new Set(["host"]) }; // docker build is heavy too: its reminder already shown
        const first = evaluateCommand({ command, state, host: calm, rules });
        assert.equal(first.rule, id, command);
        assert.equal(first.action, "allow", command);
        assert.equal(first.remind, true, command);
        assert.equal(evaluateCommand({ command, state, host: calm, rules }).rule, undefined, command);
        for (const loaded of [`infra:${skill}`, skill]) {
            assert.equal(evaluateCommand({
                command,
                loadedSkills: new Set([loaded]),
                state: fresh(),
                host: calm,
                rules,
            }).remind, undefined, `${command} with ${loaded}`);
        }
    }
    for (const command of [
        "kubectl get pods",
        "grep -rn terraform .",
        "grep -rn helm .",
        "docker ps",
        "helm list",
        "terraform version",
    ]) {
        assert.equal(evaluateCommand({ command, state: fresh(), host: calm, rules }).rule, undefined, command);
    }
});
void test("long flag runs in infra commands do not backtrack", () => {
    const flags = Array.from({ length: 30 }, (_, i) => `--f${String(i)}`).join(" ");
    const cases = [
        [`terraform ${flags} plan`, "terraform-local"],
        [`terraform ${flags} apply`, "terraform"],
        [`terraform ${flags} nope`, undefined],
        [`kubectl ${flags} rollout status x`, "k8s-local"],
        [`kubectl ${flags} delete pod x`, "k8s"],
        [`kubectl ${flags} get pods`, undefined],
        [`kubectl ${"-n a ".repeat(30)}x y`, undefined],
    ];
    for (const [command, rule] of cases) {
        const start = performance.now();
        const result = evaluateCommand({
            command,
            state: fresh(),
            host: calm,
            rules,
        });
        assert.ok(performance.now() - start < 100, command);
        assert.equal(result.rule, rule, command);
    }
});
void test("the infra risk rules still win over the infra reminders", () => {
    const cases = [
        ["terraform apply", "terraform"],
        ["tofu destroy", "terraform"],
        ["terraform plan && terraform apply", "terraform"],
        ["kubectl delete pod x", "k8s"],
        ["helm uninstall x", "k8s"],
        ["kubectl apply -f m.yaml && kubectl delete pod x", "k8s"],
    ];
    for (const [command, rule] of cases) {
        const result = evaluateCommand({
            command,
            state: fresh(),
            host: calm,
            rules,
        });
        assert.equal(result.action, "ask", command);
        assert.equal(result.rule, rule, command);
    }
});
