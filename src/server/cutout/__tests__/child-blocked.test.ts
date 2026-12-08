import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AREA,
  alive,
  CHILD_ENV,
  picture,
  until,
  workDir,
} from "@/server/cutout/__tests__/stand-ins/harness";

// A cut-out process whose parent is gone while the model holds its main
// thread. The real child's side of the line runs in a real process, around a
// segmenter that blocks as the native call does: no model, no runtime.
const BLOCKED = join(
  process.cwd(),
  "src/server/cutout/__tests__/stand-ins/blocks-main-thread.mjs",
);

let children: ChildProcess[] = [];

const exited = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null;

// Started as the runner starts the real one; the photo is sent at once.
function start(modelPath: string, blockMs: number) {
  const env: Record<string, string> = {};
  for (const key of CHILD_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  const child = spawn(process.execPath, [BLOCKED, modelPath, String(blockMs)], {
    env: env as unknown as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  children.push(child);
  child.on("error", () => {});
  for (const stream of child.stdio) stream?.on("error", () => {});
  child.stdout?.resume();
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const answered: Buffer[] = [];
  child.stdio[3]?.on("data", (chunk: Buffer) => {
    answered.push(chunk);
  });
  child.stdin?.write(picture(200, 40, 20));
  return {
    child,
    blocking: () => stderr.includes("blocking"),
    stderr: () => stderr,
    answer: () => Buffer.concat(answered),
  };
}

afterEach(async () => {
  // A child that outlived its case ends by itself when its block does.
  await until(() => children.every(exited), 10_000);
  const left = children.filter(
    (child) => child.pid !== undefined && alive(child.pid),
  );
  for (const child of left) child.kill("SIGKILL");
  children = [];
  expect(left.map((child) => child.pid)).toEqual([]);
}, 15_000);

describe("a cut-out process whose main thread the model holds", () => {
  it("left alone, it answers its mask once the model returns", async () => {
    const work = workDir();
    try {
      const one = start(work.modelPath, 1_500);
      expect(await until(() => exited(one.child), 8_000)).toBe(true);
      expect(one.child.exitCode, one.stderr()).toBe(0);

      const answer = one.answer();
      const end = answer.indexOf(10);
      expect(end).toBeGreaterThan(0);
      expect(
        JSON.parse(answer.subarray(0, end).toString("utf8")),
      ).toMatchObject({ mask: AREA });
      const mask = answer.subarray(end + 1);
      expect(mask).toHaveLength(AREA);
      expect(new Set(mask)).toEqual(new Set([200]));
    } finally {
      work.remove();
    }
  }, 15_000);

  it("it is gone within 5 seconds of its parent's end of the line closing, though the model has not returned", async () => {
    const work = workDir();
    try {
      // A model call of eight seconds, begun before the server goes.
      const one = start(work.modelPath, 8_000);
      expect(await until(() => one.blocking(), 5_000), one.stderr()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(exited(one.child)).toBe(false);

      // The server stopped, or crashed: nobody is left to answer.
      const at = Date.now();
      one.child.stdin?.end();
      const gone = await until(() => exited(one.child), 5_000);
      const after = Date.now() - at;
      expect(gone, `still running ${after} ms after the line closed`).toBe(
        true,
      );
      expect(one.child.pid !== undefined && alive(one.child.pid)).toBe(false);
      // It did not stay to answer a parent that is not there.
      expect(one.answer()).toHaveLength(0);
    } finally {
      work.remove();
    }
  }, 20_000);
});
