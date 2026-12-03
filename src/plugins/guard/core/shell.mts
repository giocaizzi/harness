// The guard's shell reader: the unbash AST (shell/parse.mts) walked into what a command runs (shell/scan.mts).
// Pure, no I/O. It splits a command into simple commands, with a compound command's keywords (`do`, `fi`, `{`…) as
// pseudo-commands of their own, blanks quoted text (data, not code), drops heredoc bodies and comments, and finds the
// payloads that run as code although they are written as data:
//   - the string after a shell's -c (combined flags like -lc, `--`, $'…' quoting), eval's arguments,
//     cmd /c, powershell|pwsh -Command, a heredoc or echo/printf/cat piped into a shell,
//   - ssh's remote command (marked remote, with the host), docker|podman|kubectl exec's command,
//   - $(…) and `…` anywhere outside single quotes, double-quoted ones included.
// Each payload is read again the same way, three levels deep at most. What cannot be read statically (an encoded
// PowerShell command, base64 decoded into a shell, nesting past the cap) marks the command opaque.

export { codeOf, scan } from "./shell/scan.mjs";
export { commandWords, wrapped } from "./shell/wrappers.mjs";
export { dynamicText, reservedEnd } from "./shell/reserved.mjs";
export { analyze, units } from "./shell/analyze.mjs";

export { WRAPPER_OPTIONS, WRAPPERS } from "./constants.mjs";
