// The real child's side of the line (runChild, loaded as the entry loads
// it) around a segmenter that holds the main thread, as the model's native
// call does: nothing in this process's event loop runs until it returns.
// The block ends by itself (argv's second place, in milliseconds; 8 s when
// left out) and never polls or yields.
import { createWriteStream, writeFileSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url).href;
const { runChild } = await import(at("../../child-main.ts"));

const blockMs = Number(process.argv[3] ?? 8_000);

await runChild({
  argv: process.argv.slice(2, 3),
  stdin: process.stdin,
  answer: createWriteStream(null, { fd: 3, autoClose: false }),
  stdout: process.stdout,
  stderr: process.stderr,
  loadRuntime: async () => ({}),
  segmentOnce: async (_modelPath, rgb, loaded) => {
    loaded?.();
    // Told on stderr, so the test knows the block has begun.
    writeFileSync(2, "blocking\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, blockMs);
    const mask = new Uint8Array(1024 * 1024);
    for (let i = 0; i < mask.length; i++) mask[i] = rgb[i * 3];
    return mask;
  },
  exit: (code) => process.exit(code),
  platform: process.platform,
  writeFile: writeFileSync,
});
