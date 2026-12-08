import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// For the tests that start a cut-out process: the stand-in scripts beside
// this file (each one way such a process can end), what they noted, and the
// shape the runner is expected to have. The stand-ins speak the real
// protocol by hand: the model's path in argv, the photo on stdin, the answer
// on file descriptor 3.

export const SIDE = 1024;
export const AREA = SIDE * SIDE;
export const PHOTO_BYTES = AREA * 3;

// The real cut-out process's entry, by its path from the app's root.
export const ENTRY_PATH = "scripts/cutout-child.mjs";
export const ENTRY = join(process.cwd(), "scripts", "cutout-child.mjs");

// All a cut-out process may find in its environment.
export const CHILD_ENV = ["PATH", "NODE_ENV", "TMPDIR", "LANG"];
// What macOS itself adds to every process it starts.
const OS_OWN = new Set(["__CF_USER_TEXT_ENCODING"]);
export const childEnvKeys = (env: Record<string, unknown>) =>
  Object.keys(env).filter((key) => !OS_OWN.has(key));

export type StandIn =
  | "answers"
  | "records"
  | "answers-slowly"
  | "lingers"
  | "reports-env"
  | "exits-1"
  | "exits-0-silent"
  | "short-answer"
  | "garbage"
  | "says-runtime"
  | "says-memory"
  | "kills-itself"
  | "terms-itself"
  | "heap-abort"
  | "aborts-quietly"
  | "never-answers"
  | "ignores-stdin";

export const standIn = (name: StandIn) =>
  join(process.cwd(), "src/server/cutout/__tests__/stand-ins", `${name}.mjs`);

// What src/server/cutout/child-runner.ts is expected to export.
export interface ChildRun {
  // SIDE x SIDE grey bytes.
  mask: Uint8Array;
  // The child's own peak resident memory, in kilobytes.
  peakRssKb: number;
  seconds: number;
}

export interface CutoutRunner {
  // One cut-out in one child process. Settles only once that child is gone;
  // a second call waits for the slot. Throws a CutoutFailure when the child
  // brings no mask back, a CutoutCancelled when the server chose to kill it.
  run(request: {
    modelPath: string;
    rgb: Uint8Array;
    signal?: AbortSignal;
  }): Promise<ChildRun>;
  alive(): unknown;
  killAll(why: string): unknown;
}

export interface RunnerModule {
  CHILD_ENV_KEYS: readonly string[];
  childEnv(source: Record<string, string | undefined>): Record<string, string>;
  createCutoutRunner(options: {
    entry: string;
    node?: string;
    graceMs?: number;
    log(message: string, error?: unknown): void;
  }): CutoutRunner;
  childSegmenter(options: {
    id: string;
    modelPath: string;
    runner: CutoutRunner;
    log?(message: string, error?: unknown): void;
  }): StoppableSegmenter;
  // The process's own runner, on the real entry.
  cutoutRunner(): CutoutRunner;
  // The server is stopping: the running child is killed.
  stopCutoutChildren(): unknown;
  CutoutCancelled: new (why?: string) => Error;
}

export async function runnerModule(): Promise<RunnerModule> {
  return await import("@/server/cutout/child-runner");
}

// A segmenter as the loop is to call it: with a way to be told to stop.
export interface StoppableSegmenter {
  id: string;
  segment(
    rgb: Uint8Array,
    options?: { signal?: AbortSignal },
  ): Promise<Uint8Array>;
}

// A folder of a test's own. The stand-ins write what they did beside the
// model path they are handed, so the folder is also where the test reads.
export function workDir() {
  const dir = mkdtempSync(join(tmpdir(), "kiln-cutout-child-"));
  return {
    dir,
    modelPath: join(dir, "model.onnx"),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export interface ChildEvent {
  event: "start" | "end";
  pid: number;
  at: number;
}

export function childEvents(dir: string): ChildEvent[] {
  const file = join(dir, "children.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as ChildEvent)
    .sort((a, b) => a.at - b.at);
}

export const started = (dir: string) =>
  childEvents(dir).filter((event) => event.event === "start");

export interface ChildReport {
  env: Record<string, string>;
  argv: string[];
  execArgv: string[];
  bytes: number;
  sha256: string;
}

export const childReport = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as ChildReport;

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function until(
  check: () => boolean,
  withinMs = 5_000,
): Promise<boolean> {
  const end = Date.now() + withinMs;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return check();
}

// Ends whatever a test left running, and says whether anything was.
export function endChildren(dir: string): number[] {
  const left = started(dir)
    .map((child) => child.pid)
    .filter(alive);
  for (const pid of left) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone in the meantime.
    }
  }
  return left;
}

export function picture(r: number, g: number, b: number): Uint8Array {
  const rgb = new Uint8Array(PHOTO_BYTES);
  for (let i = 0; i < AREA; i++) rgb.set([r, g, b], i * 3);
  return rgb;
}

// A flat photo of one colour: its red is what the answering stand-ins give
// back as the mask.
export const flatPhoto = (size: string, colour: string) =>
  new Uint8Array(
    execFileSync("magick", ["-size", size, `xc:${colour}`, "png:-"]),
  );

export function pngHeader(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: png[24],
    colourType: png[25],
  };
}

// The grey values a mask PNG holds.
export const greys = (png: Uint8Array) =>
  new Set(
    execFileSync("magick", ["png:-", "-depth", "8", "gray:-"], {
      input: png,
      maxBuffer: 64 << 20,
    }),
  );
