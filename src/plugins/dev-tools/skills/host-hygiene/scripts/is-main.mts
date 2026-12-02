import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Whether node started `moduleUrl` as its main script (`argv1` is `process.argv[1]`, which only an entry reads). Both
// sides go through realpath: node resolves the main module's symlinks, so a script called through a symlinked path
// (macOS's /tmp, a linked plugin dir) would otherwise never run its main. A plugin installs alone, so this file is
// copied, not shared; tests/copied-constants.test.mjs keeps the copies equal.
export function isMain(moduleUrl: string, argv1: string | undefined): boolean {
  if (argv1 === undefined || argv1 === "") return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}
