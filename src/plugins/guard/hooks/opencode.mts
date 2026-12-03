// opencode 2 loads this file's default export as a plugin definition (`id`, `setup`); `scripts/install.mjs` writes a
// stub that re-exports it.
import { guardDefinition } from "../adapters/opencode.mjs";

export default guardDefinition();
