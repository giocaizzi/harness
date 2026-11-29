import assert from "node:assert/strict";
import { test } from "node:test";

import { runMeshE2e } from "./e2e/mesh.mjs";

void test(
  "mesh end to end: six processes register, message, broadcast, crash, close and clean up",
  { timeout: 120_000 },
  async () => {
    const { failures } = await runMeshE2e();
    assert.deepEqual(failures, []);
  },
);
