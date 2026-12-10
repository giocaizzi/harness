const INPUT_LIMIT_BYTES = 64 * 1024;
const INPUT_DEADLINE_MS = 1000;
export function readBoundedStdin() {
    return new Promise((resolveInput) => {
        const stream = process.stdin;
        const chunks = [];
        let size = 0;
        let settled = false;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            stream.off("data", onData);
            stream.off("end", onEnd);
            stream.off("error", onError);
            if (!result.ok)
                stream.destroy();
            resolveInput(result);
        };
        const onData = (chunk) => {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.byteLength;
            if (size > INPUT_LIMIT_BYTES) {
                finish({ ok: false, reason: "stdin limit" });
                return;
            }
            chunks.push(bytes);
        };
        const onEnd = () => {
            finish({ ok: true, bytes: Buffer.concat(chunks, size) });
        };
        const onError = () => {
            finish({ ok: false, reason: "stdin read" });
        };
        const timer = setTimeout(() => {
            finish({ ok: false, reason: "stdin deadline" });
        }, INPUT_DEADLINE_MS);
        stream.on("data", onData);
        stream.once("end", onEnd);
        stream.once("error", onError);
        stream.resume();
    });
}
