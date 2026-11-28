import assert from "node:assert/strict";
import { test } from "node:test";
import { shellEdit } from "./engine.mjs";

void test("shell edits judged where they write: cd, variables and sed -i operands (G08)", () => {
  const edit = (c: string) =>
    shellEdit(c, { TMPDIR: "/var/folders/ab/xyz/T/" });
  assert.equal(
    edit("cd /private/tmp/s && cat > smoke.py <<EOF\nx\nEOF"),
    false,
  );
  assert.equal(
    edit("S=/private/tmp/x; cd $S/scripts && cat > f.py <<EOF\nx\nEOF"),
    false,
  );
  assert.equal(edit("sed -i '' s/a/b/ /private/tmp/x/scan.py"), false);
  assert.equal(edit("perl -pi -e 's/a/b/' /tmp/x.txt"), false);
  assert.equal(edit("sed -i s/a/b/ src/x.py"), true);
  assert.equal(edit("cd src && cat > x.py <<EOF\nx\nEOF"), true);
  assert.equal(edit("sed -i -e s/a/b/ /tmp/a src/b"), true);
});
