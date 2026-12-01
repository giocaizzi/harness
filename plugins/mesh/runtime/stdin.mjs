// A command hook's payload: standard input read to its end, within a deadline, so a harness that leaves the pipe open
// never keeps the hook alive.
const STDIN_DEADLINE_MS = 3000;
export function readPayload(deadlineMs = STDIN_DEADLINE_MS) {
    return new Promise((resolve) => {
        if (process.stdin.isTTY) {
            resolve("");
            return;
        }
        const chunks = [];
        const finish = () => {
            clearTimeout(timer);
            // Past the deadline the listener and the handle must not keep the hook alive.
            process.stdin.removeAllListeners();
            process.stdin.pause();
            process.stdin.unref();
            resolve(Buffer.concat(chunks).toString("utf8"));
        };
        const timer = setTimeout(finish, deadlineMs);
        process.stdin.on("data", (chunk) => chunks.push(chunk));
        process.stdin.on("end", finish);
        process.stdin.on("error", finish);
    });
}
