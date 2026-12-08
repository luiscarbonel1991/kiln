import { performance } from "node:perf_hooks";
import { resourceUsage } from "node:process";
import { Worker } from "node:worker_threads";

// The cut-out process's side of the line. Its entry file hands it the
// process's streams and the segmenter; it reads one photo, answers one mask
// and ends, so the memory the model held goes back to the machine.
//
// In: the model file's path as the one argument, the photo's bytes on stdin.
// Out, on file descriptor 3: one line of JSON, then the mask's bytes; or a
// line that names why there is none. stdout and stderr are for the log.
// stdin stays open after the photo: its end means the server is gone, and
// the process ends at once rather than run on holding the model. While the
// model's native call holds the main thread, a watcher on a thread of its
// own is what sees that end.
//
// Started with --check in place of a model file, it only loads the runtime
// and says so: what an image's build, or whoever runs this Kiln, asks to
// know whether this machine can cut out at all.
//
// Node loads this file as it is, from a plain script: it imports only Node's
// own modules and uses nothing a type stripper cannot erase.

export const SIDE = 1024;
// The photo: SIDE x SIDE, three bytes a pixel.
export const PHOTO_BYTES = SIDE * SIDE * 3;
// The mask: SIDE x SIDE, one byte a pixel.
export const MASK_BYTES = SIDE * SIDE;

export interface ChildDeps {
  // The arguments after the script's own: the model's path, or --check.
  argv: string[];
  stdin: NodeJS.ReadableStream;
  // File descriptor 3: the answer and nothing else.
  answer: NodeJS.WritableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  // Loads the runtime and nothing else.
  loadRuntime(): Promise<unknown>;
  // One session, one run. `loaded` is called once the model is ready, so
  // the answer can say how long each half took.
  segmentOnce(
    modelPath: string,
    rgb: Uint8Array,
    loaded: () => void,
  ): Promise<Uint8Array>;
  exit(code: number): void;
  platform: NodeJS.Platform;
  // The one file it may write: its own out-of-memory score, on Linux.
  writeFile(path: string, data: string): void;
}

// Resolves once the bytes have left: a pipe is never cut short by the exit.
function write(
  stream: NodeJS.WritableStream,
  bytes: string | Uint8Array,
): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(bytes, (error) => (error ? reject(error) : resolve()));
  });
}

function readPhoto(stdin: NodeJS.ReadableStream): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let got = 0;
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      got += chunk.length;
      if (got < PHOTO_BYTES) return;
      stdin.off("data", onData);
      // Still read, so that its end is seen.
      stdin.resume();
      resolve(new Uint8Array(Buffer.concat(chunks).subarray(0, PHOTO_BYTES)));
    };
    stdin.on("data", onData);
  });
}

// The model's native load and run hold the main thread for seconds: no
// event of stdin's is seen there until they return. So once the photo is
// in, a second thread reads the same descriptor (nothing more is ever sent
// on it), and on its end kills the whole process: an exit asked for from a
// worker would end the worker only. It runs from this string, so there is
// no second file to find, and it is handed the descriptor's number alone.
const WATCHER = `
const { workerData } = require("node:worker_threads");
const { Socket } = require("node:net");
const gone = () => process.kill(process.pid, "SIGKILL");
const line = new Socket({ fd: workerData.fd, readable: true, writable: false });
line.on("end", gone);
line.on("close", gone);
line.on("error", gone);
line.resume();
`;

// Only a real stdin has a descriptor to watch; best effort, as the main
// thread still sees the end whenever it is free.
function watchParent(stdin: NodeJS.ReadableStream): void {
  const fd = (stdin as { fd?: unknown }).fd;
  if (typeof fd !== "number") return;
  try {
    const watcher = new Worker(WATCHER, { eval: true, workerData: { fd } });
    watcher.on("error", () => {});
    watcher.unref();
  } catch {
    // The cut-out goes on without it.
  }
}

// The failures the segmenter can name; the server has words for each.
function namedFailure(error: unknown): "runtime" | "memory" | null {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "runtime" || code === "memory" ? code : null;
}

const said = (error: unknown) =>
  error instanceof Error ? (error.stack ?? error.message) : String(error);

export async function runChild(deps: ChildDeps): Promise<void> {
  const [modelPath] = deps.argv;
  if (modelPath === undefined) {
    await write(
      deps.stderr,
      "The cut-out process is started by Kiln's server: node scripts/cutout-child.mjs <model file>, with the photo on stdin and the answer on file descriptor 3. To see whether this machine can load the runtime: node scripts/cutout-child.mjs --check\n",
    );
    deps.exit(2);
    return;
  }

  // The check reads no photo and answers nothing on descriptor 3.
  if (modelPath === "--check") {
    try {
      await deps.loadRuntime();
    } catch (error) {
      await write(
        deps.stderr,
        `This machine cannot load Kiln's cut-out runtime: ${said(error)}\n`,
      );
      deps.exit(1);
      return;
    }
    await write(deps.stdout, "Kiln's cut-out runtime loads on this machine.\n");
    deps.exit(0);
    return;
  }

  // Under memory pressure the kernel is to take this process before the
  // server or the database. Best effort: a container may refuse the write.
  if (deps.platform === "linux") {
    try {
      deps.writeFile("/proc/self/oom_score_adj", "1000");
    } catch {
      // The cut-out goes on without it.
    }
  }

  let ended = false;
  const end = (code: number) => {
    if (ended) return;
    ended = true;
    deps.exit(code);
  };
  // The server stopped or crashed: nobody is left to answer.
  const parentGone = () => end(3);
  deps.stdin.on("end", parentGone);
  deps.stdin.on("close", parentGone);
  deps.stdin.on("error", parentGone);

  try {
    const rgb = await readPhoto(deps.stdin);
    watchParent(deps.stdin);
    const startedAt = performance.now();
    let loadedAt = startedAt;
    let mask: Uint8Array;
    try {
      mask = await deps.segmentOnce(modelPath, rgb, () => {
        loadedAt = performance.now();
      });
    } catch (error) {
      if (ended) return;
      const failed = namedFailure(error);
      if (!failed) throw error;
      await write(deps.stderr, `${said(error)}\n`);
      await write(deps.answer, `${JSON.stringify({ failed })}\n`);
      end(0);
      return;
    }
    if (ended) return;
    if (mask.length !== MASK_BYTES) {
      throw new Error(
        `a mask of ${mask.length} bytes is not ${SIDE} x ${SIDE}`,
      );
    }
    const line = {
      mask: MASK_BYTES,
      // In kilobytes.
      peakRssKb: resourceUsage().maxRSS,
      loadMs: Math.round(loadedAt - startedAt),
      runMs: Math.round(performance.now() - loadedAt),
    };
    await write(deps.answer, `${JSON.stringify(line)}\n`);
    await write(deps.answer, mask);
    end(0);
  } catch (error) {
    await write(deps.stderr, `${said(error)}\n`).catch(() => {});
    end(1);
  }
}
