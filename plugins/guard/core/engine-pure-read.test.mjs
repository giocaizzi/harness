import assert from "node:assert/strict";
import { test } from "node:test";
import { pureRead } from "./engine.mjs";
void test("pureRead: plain reads of non-secret files only (G24)", () => {
    for (const c of [
        "sed -n 36,56p a/b.md",
        "sed -n 5p f",
        "cat a b",
        "head -n 5 f",
        "tail -20 f",
        "cd r && cat f",
        "less docs/x.md",
    ])
        assert.equal(pureRead(c), true, c);
    for (const c of [
        "sed -n 's/a/b/w o' f",
        "sed -n 1,5p",
        "sed 1p f",
        "cat",
        "cat -",
        "cat a > b",
        "cat a | sh",
        'cat "a b"',
        "cat $F",
        "cat *.md",
        "cat .env",
        "cat .env.local",
        "cat ~/.netrc",
        "head ~/.ssh/known_hosts",
        "cat k.pem",
        "cat my-secrets.txt",
        "cat token.go",
        "cat /dev/zero",
        "cd ~/.ssh && cat config",
        "cd a; cat f",
        "cd a && cd b && cat f",
        "grep x f",
        "cat a && rm b",
        // Review of #207: outside the working tree goes to the harness's own prompt, and more secret names.
        "cd /r && cat f",
        "cat /etc/hosts",
        "cat ~/.config//gh/hosts.yml",
        "cd ~/.config/ && cat gh/hosts.yml",
        "cat //proc/self/environ",
        "cd / && cat proc/self/environ",
        "cat a/../b",
        "cat a//b",
        "cat ~/.codex/auth.json",
        "cat terraform.tfstate",
        "cat prod.tfvars",
        "cat prod.env",
        "cat .git/config",
        "cat .zsh_history",
        // Round 2: Windows drives and PowerShell's env: drive, and the cd dir joined to the path.
        "cat C:/Users/me/.config/glab-cli/config.yml",
        "more C:/Users/me/AppData/Roaming/gh/hosts.yml",
        "cd C:/Users/me && cat .claude.json",
        "cat env:ANTHROPIC_API_KEY",
        "cat a\\b",
        "cd .config && cat gh/hosts.yml",
    ])
        assert.equal(pureRead(c), false, c);
});
