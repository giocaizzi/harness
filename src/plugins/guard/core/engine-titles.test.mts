import assert from "node:assert/strict";
import { test } from "node:test";
import { badTitle } from "./engine.mjs";
import { rules } from "./rules.mjs";

void test("every title in a command is read: heredocs, -F -, chains, payloads, gh pr edit, the first -m only", () => {
  const title = (command: string) => badTitle(command, rules);
  assert.equal(
    title("git commit -m \"$(cat <<'EOF'\nwhatever\nEOF\n)\""),
    "whatever",
  );
  assert.equal(title("git commit -F - <<'EOF'\nBad\nEOF"), "Bad");
  assert.equal(title("git commit --file=- <<EOF\nBad\nEOF"), "Bad");
  assert.equal(title("git commit -F- <<'EOF'\nfix: ok\nEOF"), null);
  assert.equal(
    title('git commit -m "feat: x" && gh pr create --title "Bad PR"'),
    "Bad PR",
  );
  assert.equal(title("gh pr edit 3 --title=Bad"), "Bad");
  assert.equal(title("bash -c 'git commit -m Bad'"), "Bad");
  assert.equal(title('git commit -m "$msg" -m "Co-Authored-By: x"'), null);
  assert.equal(title('git commit -m "Bad" -m "feat: x"'), "Bad");
  assert.equal(title("git commit -mBad"), "Bad");
  assert.equal(title('git commit -m "  feat: ok"'), "  feat: ok");
  assert.equal(
    title('git commit -m "fix: 123"'),
    "fix: 123",
    "the org check wants a lowercase letter first",
  );
  assert.equal(
    title('git commit -m "feat(a,b): x"'),
    "feat(a,b): x",
    "and no comma in the scope",
  );
});
