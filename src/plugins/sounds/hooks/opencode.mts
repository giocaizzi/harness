// opencode loads every exported function of this file as a plugin, and `scripts/install.mjs` writes a stub that
// re-exports it: export the plugin and nothing else.
export { SoundsPlugin } from "../adapters/opencode.mjs";
