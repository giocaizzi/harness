// The spinner setting: `tool` names the running tool in the spinner, `native` leaves Claude Code's own verb.
export function spinnerSettings(options) {
    return { mode: options.spinner === "native" ? "native" : "tool" };
}
