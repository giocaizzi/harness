import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeAsk, codexRules, opencodeAsks } from "./engine.mjs";
import { rules } from "./rules.mjs";
function defined(value) {
    if (value === undefined || value === null)
        throw new Error("Missing expected value");
    return value;
}
function tuple(...values) {
    return values;
}
void test("nativeAsk: only a plain command starting with a risky prefix is left to the harness prompt", () => {
    assert.equal(nativeAsk("rm -rf build/x", "rm", rules), true);
    assert.equal(nativeAsk("  git reset --hard", "reset", rules), true);
    assert.equal(nativeAsk("git push -f origin x", "force", rules), true);
    for (const [c, rule] of [
        tuple("git clean -fdx", "clean"),
        tuple("git checkout -- .", "discard"),
        tuple("git stash drop", "stash"),
        tuple("git branch -D x", "branch-delete"),
        tuple("git push --mirror", "push-delete"),
        tuple("git push --no-verify", "no-verify"),
        tuple("git rm -rf x", "git-rm"),
    ])
        assert.equal(nativeAsk(defined(c), defined(rule), rules), true, c);
    for (const [command, rule] of [
        // Codex runs these without its prompt rules (it does not parse expansions): all ran unasked in review.
        tuple("rm -r $PWD/victim", "rm"),
        tuple("rm -r victim*", "rm"),
        tuple('rm -R "$PWD"/victim', "rm"),
        tuple("rm -r vic\\tim", "rm"),
        tuple("rm -r ~/x", "rm"),
        tuple("rm -rf ~/x", "rm"),
        tuple("git reset --hard $NOPE", "reset"),
        tuple("git push --force origin $NOPE", "force"),
        tuple("terraform apply $NOPE", "terraform"),
        tuple("rm -r 'a b'", "rm"),
        tuple("rm -r {a,b}", "rm"),
        tuple("rm -r a?", "rm"),
        tuple("rm -r x # y", "rm"),
        tuple("rm -r\tx", "rm"),
        tuple("cd x && rm -rf y", "rm"), // another command first
        tuple("rm -rf y; ls", "rm"),
        tuple("rm -rf $(pwd)", "rm"),
        tuple("rm  -rf y", "rm"), // double space: the harness matcher would not see the prefix
        tuple("FOO=1 rm -rf y", "rm"),
        tuple("rm -rfv y", "rm"),
        tuple("git push origin x --force", "force"), // flag not in prefix position
        tuple("git -C x reset --hard", "reset"), // a prompt rule cannot skip git's global options
        tuple("find . -delete", "find"), // no prefixes
        tuple("git push origin --delete main", "push-delete"), // only --mirror and --prune are prefixes
        tuple("gh pr merge 1 --admin", "merge"), // no prefixes
    ])
        assert.equal(nativeAsk(defined(command), defined(rule), rules), false, command);
});
void test("every prefix is risky under its own rule, and renders for Codex and opencode", () => {
    for (const r of rules.risky)
        for (const p of r.prefixes ?? [])
            assert.match(`${p.join(" ")} x`, new RegExp(r.match, "i"), p.join(" "));
    assert.match(codexRules(rules), /^prefix_rule\(pattern = \["rm","-rf"\], decision = "prompt", justification = "guard: recursive delete"\)$/m);
    assert.equal(opencodeAsks(rules)["git reset --hard *"], "ask");
});
void test("the secrets prefixes leave plain secret reads to the Codex and opencode prompts", () => {
    assert.equal(nativeAsk("bws secret get 0000", "secrets", rules), true);
    assert.equal(nativeAsk("cat .env", "secrets", rules), true);
    assert.equal(nativeAsk("op item get github --reveal", "secrets", rules), false);
    assert.equal(nativeAsk("env | grep TOKEN", "secrets-env", rules), false);
    assert.equal(opencodeAsks(rules)["pass show *"], "ask");
});
void test("the new risky rules reach Codex and opencode as prompt prefixes (D3)", () => {
    const rulesFile = codexRules(rules);
    for (const p of [
        '["docker","volume","rm"]',
        '["gh","repo","delete"]',
        '["kubectl","delete"]',
        '["helm","uninstall"]',
        '["tofu","destroy"]',
        '["git","filter-repo"]',
        '["mkfs"]',
    ])
        assert.ok(rulesFile.includes(`pattern = ${p}`), p);
    assert.equal(opencodeAsks(rules)["docker volume rm *"], "ask");
    assert.equal(nativeAsk("docker volume rm app_db", "docker", rules), true);
    assert.equal(nativeAsk("gcloud projects delete p", "cloud-delete", rules), false);
});
