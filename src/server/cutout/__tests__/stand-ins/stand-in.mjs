// What every stand-in for the cut-out process shares. A stand-in is started
// as the real one is: the model file's path as its one argument, the photo's
// 3,145,728 bytes on stdin (left open after them), and its answer due on
// file descriptor 3: one line of JSON, then the mask's 1,048,576 bytes.
// It has nowhere to write but beside the model path it was handed, so that
// is where it notes what it did, for the test to read.
import { appendFileSync, createWriteStream } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";

export const AREA = 1024 * 1024;
export const PHOTO_BYTES = AREA * 3;
export const modelPath = process.argv[2];
export const beside = (name) => join(dirname(modelPath), name);

export function note(event, more = {}) {
  appendFileSync(
    beside("children.jsonl"),
    `${JSON.stringify({
      event,
      pid: process.pid,
      at: performance.timeOrigin + performance.now(),
      ...more,
    })}\n`,
  );
}

// Notes that it started, then runs `work` with the photo once all of it has
// arrived. Like the real one, it ends when its parent's end of stdin closes.
export function onPhoto(work) {
  note("start");
  const chunks = [];
  let got = 0;
  let handed = false;
  process.stdin.on("data", (chunk) => {
    chunks.push(chunk);
    got += chunk.length;
    if (!handed && got >= PHOTO_BYTES) {
      handed = true;
      work(Buffer.concat(chunks).subarray(0, PHOTO_BYTES));
    }
  });
  process.stdin.on("end", () => process.exit(3));
  process.stdin.on("error", () => process.exit(3));
  // A stand-in never outlives the test that started it.
  setTimeout(() => process.exit(0), 30_000);
}

// The mask a stand-in answers: each pixel's red, so the parent's test can
// tell the photo it sent from any other.
export function redOf(rgb) {
  const mask = Buffer.alloc(AREA);
  for (let i = 0; i < AREA; i++) mask[i] = rgb[i * 3];
  return mask;
}

// A peak of 8 GB, in kilobytes, and times a real one could report.
export const DONE = { mask: AREA, peakRssKb: 8_388_608, loadMs: 12, runMs: 34 };

// Writes the answer's line and its bytes, and ends once they have left
// (unless told to stay).
export function answer(line, bytes, { stay = false } = {}) {
  const out = createWriteStream(null, { fd: 3 });
  out.on("error", () => process.exit(4));
  out.write(typeof line === "string" ? line : `${JSON.stringify(line)}\n`);
  if (bytes) out.write(bytes);
  out.end(() => {
    note("end");
    if (!stay) process.exit(0);
  });
}
