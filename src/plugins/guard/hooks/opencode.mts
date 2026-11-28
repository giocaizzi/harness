// opencode loads every export of this file as a plugin (`scripts/install.mjs` writes `export * from` it): export
// the plugin and nothing else. The adapter takes argv as an argument; this entry is where it comes from.
import { GuardPlugin as guardPlugin } from "../adapters/opencode.mjs";

export const GuardPlugin = ((ctx, deps) =>
  guardPlugin(ctx, { argv: process.argv, ...deps })) as typeof guardPlugin;
