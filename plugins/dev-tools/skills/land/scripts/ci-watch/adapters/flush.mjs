// Flushing stdout and stderr before an entry exits on a signal.
/** Stdout to a pipe is asynchronous: waits for the pending writes (at most 1 s) so an exit loses no line. */
export const flushOutput = () => Promise.race([
    Promise.all([process.stdout, process.stderr].map((s) => new Promise((resolve) => {
        s.write("", () => {
            resolve();
        });
    }))),
    new Promise((resolve) => setTimeout(resolve, 1000)),
]);
