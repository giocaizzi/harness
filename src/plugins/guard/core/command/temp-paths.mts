import { defined } from "./util.mjs";
import type { GuardEnv } from "../types.mjs";

// A temp path: strictly under /tmp, /private/tmp, the macOS per-user temp dir or a Windows user's AppData\Local\Temp.
// $TMPDIR, ${TMPDIR}, $env:TEMP, %TEMP% (and TMP) resolve through `env`; an unset variable, other glob, `~`, `.`/`..`
// or shell syntax is not resolvable statically, so it is not a temp path. The temp dir itself is not either.
// ponytail: `/tmp/link/` with a trailing slash follows a planted symlink; resolve with realpath if that matters.
const TEMP_VAR =
  /^(?:\$\{?(TMPDIR|TEMP|TMP)\}?|\$env:(TEMP|TMP)|%(TEMP|TMP)%)(?=[\\/]|$)/i;
// Under /var/folders only the per-user temp dir counts (`/var/folders/<a>/<b>/T/…`, its `C/` caches do not), and under
// /tmp not the sockets of tmux, X11 and ssh agents or macOS's own folders.
const UNIX_TEMP =
  /^\/(?:private\/)?(?:tmp\/(?!(?:tmux-|\.X11-unix|\.ICE-unix|ssh-|com\.apple\.|launchd-))[^/]|var\/folders\/[^/]+\/[^/]+\/T\/[^/])/;
const WINDOWS_TEMP = /^[a-z]:\/users\/[^/]+\/appdata\/local\/temp\/[^/]/i;
const norm = (p: string) =>
  p
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/(.)\/$/, "$1");
export function isTempPath(target: string, env: GuardEnv = {}): boolean {
  const path = target.replace(
    TEMP_VAR,
    (
      m: string,
      a: string | undefined,
      b: string | undefined,
      c: string | undefined,
    ) => {
      const value = env[(a ?? b ?? c ?? "").toUpperCase()];
      return typeof value === "string" && value ? value : m;
    },
  );
  // A `*`/`?` glob in the last segment stays inside its parent, so it is temp when the parent is. A leading dot is
  // refused: an old bash expands `.*` to `..`.
  const glob = /^(.+)[\\/]([\w*?-][\w.*?-]*)$/.exec(path);
  if (glob && /[*?]/.test(defined(glob[2])))
    return isTempPath(defined(glob[1]), env);
  if (/^~|[*?[\]{}$%`"'(),;<>|&!]/.test(path)) return false;
  const p = norm(path);
  if (p.split("/").some((s) => s === "." || s === "..")) return false;
  const tempKeys: ("TMPDIR" | "TEMP" | "TMP")[] = ["TMPDIR", "TEMP", "TMP"];
  const tempDirs = tempKeys.map((k) => {
    const value = env[k];
    return value && norm(value).toLowerCase();
  });
  // Strictly under the environment's own temp dir counts too, whatever its layout (Linux, a CI runner).
  const underTemp = tempDirs.some(
    (d) => d && p.toLowerCase().startsWith(`${d.replace(/\/$/, "")}/`),
  );
  return (
    (UNIX_TEMP.test(p) || WINDOWS_TEMP.test(p) || underTemp) &&
    !tempDirs.includes(p.toLowerCase())
  );
}
