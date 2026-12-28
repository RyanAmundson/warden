import { writeSync } from "node:fs";
// Capture the transport primitives before loading pack code.
export const sandboxReplies = () => {
    const pause = new Int32Array(new SharedArrayBuffer(4));
    const { stringify } = JSON;
    const encode = Buffer.from.bind(Buffer);
    const writeReply = writeSync;
    const block = Atomics.wait;
    const codeOf = (cause) => (typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined);
    return (tag, value) => {
        const line = encode(`${tag} ${stringify(value)}\n`);
        for (let at = 0; at < line.length;) {
            try {
                at += writeReply(3, line, at);
            }
            catch (cause) {
                if (codeOf(cause) !== "EAGAIN")
                    throw cause;
                block(pause, 0, 0, 1);
            }
        }
    };
};
