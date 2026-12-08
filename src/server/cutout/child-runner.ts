import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CutoutFailure, SIDE } from "@/server/cutout/segmenter";

// The server's side of the cut-out process: the model runs in a process of
// its own, because one cut-out holds about 8 GB while it runs and a server
// killed for lack of memory takes every studio down with it. This module
// starts that process (one at a time for the whole server), hands it the
// photo, reads its answer and says how it ended. It never loads the model
// or its runtime, and hands the process no secret and no id.
//
// The line between the two: the model file's path as the one argument, the
// photo's bytes on stdin (left open: its end tells the child its parent is
// gone), and on file descriptor 3 one line of JSON, then the mask's bytes.
// stdout and stderr are whatever Node or the runtime prints, kept for the
// log only.

const PHOTO_BYTES = SIDE * SIDE * 3;
const MASK_BYTES = SIDE * SIDE;
// Past this the answer is not one: reading stops and the child is killed.
const MAX_ANSWER = 2 << 20;
// How much of what the child printed is kept for the log.
const KEPT = 16 * 1024;
// How long a child that answered may stay before it is killed.
const GRACE_MS = 2_000;
// V8's last line when the JavaScript heap is full, before it aborts.
const HEAP_FULL = "JavaScript heap out of memory";

// The one flag the child's Node is started with. The entry loads TypeScript
// modules of a package with no "type", and Node would say so on stderr at
// every start; stderr is kept for what went wrong.
const QUIET = "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON";

// All a cut-out process finds in its environment. Never the server's own:
// no database address, no key, no NODE_OPTIONS.
export const CHILD_ENV_KEYS = ["PATH", "NODE_ENV", "TMPDIR", "LANG"] as const;

export function childEnv(
  source: Record<string, string | undefined>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CHILD_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

// A cut-out the server chose to stop (its limit, a lost lease, the server's
// own way out). Not a failure: whoever stopped it knows what to write.
export class CutoutCancelled extends Error {
  constructor(why = "the cut-out was told to stop") {
    super(why);
    this.name = "CutoutCancelled";
  }
}

export interface CutoutRun {
  // SIDE x SIDE grey bytes.
  mask: Uint8Array;
  // The child's own peak resident memory, in kilobytes.
  peakRssKb: number;
  // From the child's start to its whole answer.
  seconds: number;
  // The child's own account: loading the model, then running it.
  loadMs?: number;
  runMs?: number;
}

export interface CutoutRunRequest {
  modelPath: string;
  rgb: Uint8Array;
  signal?: AbortSignal;
}

export interface CutoutRunner {
  // One cut-out in one child process. Settles only once that child is gone;
  // a second call waits for the slot. Throws a CutoutFailure when the child
  // brings no mask back, a CutoutCancelled when the server killed it.
  run(request: CutoutRunRequest): Promise<CutoutRun>;
  // Whether a cut-out process is alive in this server.
  alive(): boolean;
  // Kills it, as the server's own choice.
  killAll(why: string): void;
}

type Log = (message: string, error?: unknown) => void;

const AnswerLine = z.union([
  z.object({
    mask: z.literal(MASK_BYTES),
    peakRssKb: z.number().nonnegative(),
    loadMs: z.number().nonnegative(),
    runMs: z.number().nonnegative(),
  }),
  z.object({ failed: z.enum(["runtime", "memory"]) }),
]);

type Answer =
  | { kind: "mask"; run: Omit<CutoutRun, "seconds"> }
  | { kind: "failed"; code: "runtime" | "memory" }
  | { kind: "none" };

function readAnswer(bytes: Buffer): Answer {
  const end = bytes.indexOf(10);
  if (end < 0) return { kind: "none" };
  let json: unknown;
  try {
    json = JSON.parse(bytes.subarray(0, end).toString("utf8"));
  } catch {
    return { kind: "none" };
  }
  const line = AnswerLine.safeParse(json);
  if (!line.success) return { kind: "none" };
  if ("failed" in line.data) return { kind: "failed", code: line.data.failed };
  const rest = bytes.subarray(end + 1);
  if (rest.length !== MASK_BYTES) return { kind: "none" };
  return {
    kind: "mask",
    run: {
      mask: new Uint8Array(rest),
      peakRssKb: line.data.peakRssKb,
      loadMs: line.data.loadMs,
      runMs: line.data.runMs,
    },
  };
}

// The slot: one cut-out process per server process. It lives on globalThis
// (as the loop's own singleton does), so a runner made by reloaded code
// waits for the child the old code started.
interface Slot {
  // Settles when the last cut-out asked for has let go.
  tail: Promise<void>;
  running: { child: ChildProcess; kill(why: string): void } | null;
  // Set once the server's way out is wired to this slot, for the life of
  // the process.
  stopWired: boolean;
}

const globalForSlot = globalThis as unknown as { kilnCutoutSlot?: Slot };

function theSlot(): Slot {
  globalForSlot.kilnCutoutSlot ??= {
    tail: Promise.resolve(),
    running: null,
    stopWired: false,
  };
  return globalForSlot.kilnCutoutSlot;
}

function lastOf(chunks: Buffer[]): string {
  const all = Buffer.concat(chunks);
  return all.subarray(Math.max(0, all.length - KEPT)).toString("utf8");
}

function keepLast(chunks: Buffer[], chunk: Buffer): void {
  chunks.push(chunk);
  let size = 0;
  for (const one of chunks) size += one.length;
  while (chunks.length > 1 && size - chunks[0].length >= KEPT) {
    size -= chunks[0].length;
    chunks.shift();
  }
}

function startChild(
  options: { entry: string; node?: string; graceMs?: number; log: Log },
  request: CutoutRunRequest,
  slot: Slot,
): Promise<CutoutRun> {
  if (!existsSync(options.entry)) {
    options.log(
      `the cut-out process's entry file is not at ${options.entry}; Kiln must be started from its own folder`,
    );
    throw new CutoutFailure("runtime", {
      cause: new Error("the cut-out process's entry file is missing"),
    });
  }

  return new Promise<CutoutRun>((resolve, reject) => {
    const startedAt = performance.now();
    let answeredAt: number | null = null;
    let settled = false;
    // Why this runner killed the child, noted before the signal is sent, so
    // its own SIGKILL is never read as the machine's.
    let killed: { why: string; cancelled: boolean } | null = null;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const answer: Buffer[] = [];
    let answerBytes = 0;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    // No shell, none of the server's flags (spawn hands down no execArgv;
    // the one flag is the runner's own), and an environment made for it.
    const child: ChildProcess = spawn(
      options.node ?? process.execPath,
      [QUIET, options.entry, request.modelPath],
      {
        // Next's types want NODE_ENV in every environment; this one has it
        // only when the server does.
        env: childEnv(process.env) as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      },
    );

    const kill = (why: string, cancelled: boolean) => {
      killed ??= { why, cancelled };
      child.kill("SIGKILL");
    };
    const onStop = () => kill("it was told to stop", true);
    const stayed = () => {
      grace ??= setTimeout(
        () => kill("it answered and did not end", false),
        options.graceMs ?? GRACE_MS,
      );
    };

    const finish = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      request.signal?.removeEventListener("abort", onStop);
      if (slot.running?.child === child) slot.running = null;
      end();
    };

    const failed = (
      code: "runtime" | "memory" | "crashed",
      how: string,
      error?: unknown,
    ) => {
      options.log(`the cut-out process ${how} (${code})`, {
        ...(error === undefined ? {} : { error: String(error) }),
        stdout: lastOf(stdout),
        stderr: lastOf(stderr),
      });
      reject(new CutoutFailure(code, { cause: new Error(how) }));
    };

    child.on("error", (error) => {
      // Never started: there will be no exit to wait for.
      if (child.pid === undefined) {
        finish(() => failed("runtime", "could not be started", error));
      }
    });

    // A dead child's pipes say so with an error (a write to its closed stdin
    // is EPIPE). Left unhandled, that would end the server: how the child
    // ended is read from its exit instead.
    for (const stream of child.stdio) stream?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => keepLast(stdout, chunk));
    child.stderr?.on("data", (chunk: Buffer) => keepLast(stderr, chunk));

    const line = child.stdio[3];
    // Where the answer's line ends, once that is known.
    let lineEnd: number | null = null;
    line?.on("data", (chunk: Buffer) => {
      if (answerBytes > MAX_ANSWER) return;
      if (lineEnd === null) {
        const at = chunk.indexOf(10);
        if (at >= 0) lineEnd = answerBytes + at;
      }
      answer.push(chunk);
      answerBytes += chunk.length;
      if (answerBytes > MAX_ANSWER) {
        kill("it answered more than a mask", false);
      } else if (
        answeredAt === null &&
        lineEnd !== null &&
        answerBytes - lineEnd - 1 >= MASK_BYTES
      ) {
        answeredAt = performance.now();
        stayed();
      }
    });
    // An answer that has ended is all there will be.
    line?.on("end", stayed);

    child.on("close", (code, signal) => {
      finish(() => {
        if (killed?.cancelled) {
          reject(
            new CutoutCancelled(
              `the cut-out process was killed: ${killed.why}`,
            ),
          );
          return;
        }
        const read =
          answerBytes > MAX_ANSWER
            ? ({ kind: "none" } as const)
            : readAnswer(Buffer.concat(answer));
        if (read.kind === "mask") {
          const seconds =
            ((answeredAt ?? performance.now()) - startedAt) / 1000;
          resolve({ ...read.run, seconds });
          return;
        }
        const how =
          signal !== null ? `was ended by ${signal}` : `ended with ${code}`;
        if (read.kind === "failed") {
          failed(read.code, `said it could not cut out and ${how}`);
        } else if (killed) {
          failed("crashed", `was killed: ${killed.why}`);
        } else if (signal === "SIGKILL") {
          // Nobody here sent it: the kernel's out-of-memory killer, most
          // likely.
          failed("memory", `${how}, which Kiln did not send`);
        } else if (
          (signal === "SIGABRT" || code === 134) &&
          lastOf(stderr).includes(HEAP_FULL)
        ) {
          failed("memory", `${how} on a full JavaScript heap`);
        } else {
          failed("crashed", `${how} without a mask`);
        }
      });
    });

    slot.running = { child, kill: (why) => kill(why, true) };
    if (request.signal?.aborted) onStop();
    else request.signal?.addEventListener("abort", onStop, { once: true });

    // stdin is not ended after the photo: while it is open, the child knows
    // its parent lives.
    child.stdin?.write(
      Buffer.from(
        request.rgb.buffer,
        request.rgb.byteOffset,
        request.rgb.byteLength,
      ),
      () => {},
    );
  });
}

export function createCutoutRunner(options: {
  entry: string;
  // The Node that runs it; this process's own by default.
  node?: string;
  graceMs?: number;
  log: Log;
}): CutoutRunner {
  return {
    run: async (request) => {
      if (request.rgb.length !== PHOTO_BYTES) {
        throw new Error(
          `a picture of ${request.rgb.length} bytes is not ${SIDE} x ${SIDE}`,
        );
      }
      const { signal } = request;
      const cancelled = () =>
        new CutoutCancelled("the cut-out was told to stop before it started");
      if (signal?.aborted) throw cancelled();

      // Take a place in the line. The place is given up only after the one
      // before has let go, whatever happens to this cut-out meanwhile.
      const slot = theSlot();
      const before = slot.tail;
      let letGo: () => void = () => {};
      const mine = new Promise<void>((resolve) => {
        letGo = resolve;
      });
      slot.tail = before.then(() => mine);
      try {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(cancelled());
          signal?.addEventListener("abort", onAbort, { once: true });
          void before.then(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          });
        });
        if (signal?.aborted) throw cancelled();
        return await startChild(options, request, slot);
      } finally {
        letGo();
      }
    },
    alive: () => theSlot().running !== null,
    killAll: (why) => theSlot().running?.kill(why),
  };
}

// The local model as the loop's segmenter: each cut-out is one run of the
// cut-out process. What the runner throws is passed on as it is.
export function childSegmenter(options: {
  id: string;
  modelPath: string;
  runner: CutoutRunner;
  log?: Log;
}) {
  const log: Log =
    options.log ?? ((message) => console.info(`[kiln cut-out] ${message}`));
  return {
    id: options.id,
    segment: async (
      rgb: Uint8Array,
      segmentOptions?: { signal?: AbortSignal },
    ): Promise<Uint8Array> => {
      const made = await options.runner.run({
        modelPath: options.modelPath,
        rgb,
        signal: segmentOptions?.signal,
      });
      const parts =
        made.loadMs === undefined || made.runMs === undefined
          ? ""
          : ` (the model loaded in ${(made.loadMs / 1000).toFixed(1)} s and ran in ${(made.runMs / 1000).toFixed(1)} s)`;
      // What whoever runs this Kiln reads to know what a cut-out costs here.
      log(
        `the cut-out process answered in ${made.seconds.toFixed(1)} s${parts}, peak memory ${(made.peakRssKb / 1024 / 1024).toFixed(1)} GB`,
      );
      return made.mask;
    },
  };
}

// The process's own runner, on the real entry. The entry is reached by its
// path from the app's root and started as a process, never imported: the
// bundler must neither follow it nor trace the project for it.
export function cutoutRunner(): CutoutRunner {
  return createCutoutRunner({
    entry: join(
      /* turbopackIgnore: true */ process.cwd(),
      "scripts",
      "cutout-child.mjs",
    ),
    log: (message, error) =>
      console.warn(`[kiln cut-out] ${message}`, error ?? ""),
  });
}

// The server is stopping: a running cut-out process is killed. Nothing is
// written for its row; its lease expires and the sweep puts it back once.
export function stopCutoutChildren(): void {
  theSlot().running?.kill("the server is stopping");
}

// Once per server process, however often the loop restarts: the server's
// own SIGTERM and its exit take a running cut-out process with them. (A
// server that dies with no chance to run this closes the child's stdin, and
// the child ends by itself.) `onSigterm` is what else the caller wants done
// at the signal; one listener serves both, so a reload adds none.
export function stopCutoutChildrenWithServer(onSigterm?: () => void): void {
  const slot = theSlot();
  if (slot.stopWired) return;
  slot.stopWired = true;
  process.once("SIGTERM", () => {
    onSigterm?.();
    stopCutoutChildren();
  });
  process.once("exit", stopCutoutChildren);
}
