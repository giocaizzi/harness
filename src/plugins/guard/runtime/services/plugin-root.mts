import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The guard plugin's directory. The one place that knows how deep this file sits below it (runtime/services/), so a
// module that moves never changes where the manifest, the sibling plugins or the data files are looked for.
export const PLUGIN_ROOT = resolve(
  fileURLToPath(new URL("../..", import.meta.url)),
);
