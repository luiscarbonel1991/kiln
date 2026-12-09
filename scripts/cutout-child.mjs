#!/usr/bin/env node
// Kiln's cut-out process: the server starts it for one cut-out and it ends
// after it, so the memory the model held (about 8 GB) goes back to the
// machine and a kill for lack of memory takes this process, not the server.
// The model file's path is its one argument, the photo comes on stdin and
// the answer leaves on file descriptor 3. It reads no .env and is handed no
// secret. Node loads the two TypeScript modules as they are.
//
//   node scripts/cutout-child.mjs --check
// loads the runtime only and says whether this machine can run it.
import { createWriteStream, writeFileSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url).href;
const { loadRuntime, segmentOnce } = await import(
  at("../src/server/cutout/birefnet.ts")
);
const { runChild } = await import(at("../src/server/cutout/child-main.ts"));

await runChild({
  argv: process.argv.slice(2),
  stdin: process.stdin,
  answer: createWriteStream(null, { fd: 3, autoClose: false }),
  stdout: process.stdout,
  stderr: process.stderr,
  loadRuntime,
  segmentOnce: (modelPath, rgb, loaded) =>
    segmentOnce(modelPath, rgb, loadRuntime, loaded),
  exit: (code) => process.exit(code),
  platform: process.platform,
  writeFile: writeFileSync,
});
