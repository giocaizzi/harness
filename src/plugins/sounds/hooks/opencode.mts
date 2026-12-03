// opencode 2 loads this file's default export as a TUI plugin definition (`id`, `setup`); `scripts/install.mjs` writes
// a `tui.js` stub that re-exports it.
import { soundsDefinition } from "../adapters/opencode.mjs";

export default soundsDefinition();
