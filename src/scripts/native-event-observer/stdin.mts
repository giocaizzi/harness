const INPUT_LIMIT_BYTES = 64 * 1024;
const INPUT_DEADLINE_MS = 1000;

type InputRead =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: "stdin limit" | "stdin deadline" | "stdin read" };

export function readBoundedStdin(): Promise<InputRead> {
  return new Promise((resolveInput) => {
    const stream = process.stdin;
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (result: InputRead): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      if (!result.ok) stream.destroy();
      resolveInput(result);
    };
    const onData = (chunk: Buffer | string): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.byteLength;
      if (size > INPUT_LIMIT_BYTES) {
        finish({ ok: false, reason: "stdin limit" });
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = (): void => {
      finish({ ok: true, bytes: Buffer.concat(chunks, size) });
    };
    const onError = (): void => {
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
