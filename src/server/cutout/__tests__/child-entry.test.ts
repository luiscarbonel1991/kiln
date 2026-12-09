import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  alive,
  CHILD_ENV,
  ENTRY,
  ENTRY_PATH,
  until,
  workDir,
} from "@/server/cutout/__tests__/stand-ins/harness";

// The cut-out process's own entry file, the real one, started as the runner
// starts it. It is never sent a photo, so it ends before it would load the
// runtime: no model is read here.
let children: ChildProcess[] = [];

// The runner's environment: four names at most.
function runnerEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const key of CHILD_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env as unknown as NodeJS.ProcessEnv;
}

function startEntry(modelPath: string): ChildProcess {
  const child = spawn(process.execPath, [ENTRY, modelPath], {
    env: runnerEnv(),
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  // A dead child's pipes are no error of this test's.
  child.on("error", () => {});
  for (const stream of child.stdio) stream?.on("error", () => {});
  child.stdout?.resume();
  child.stderr?.resume();
  children.push(child);
  return child;
}

const exited = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null;

afterEach(() => {
  const left = children.filter((child) => !exited(child));
  for (const child of children) child.kill("SIGKILL");
  children = [];
  expect(left.map((child) => child.pid)).toEqual([]);
});

describe("the cut-out process's entry file", () => {
  it("it is a plain script that wires the BiRefNet module and the child's side of the line, and nothing else", () => {
    expect(ENTRY_PATH).toBe("scripts/cutout-child.mjs");
    expect(existsSync(ENTRY)).toBe(true);
    const source = readFileSync(ENTRY, "utf8");
    expect(source).toContain("src/server/cutout/birefnet.ts");
    expect(source).toContain("src/server/cutout/child-main.ts");
    expect(source).toContain("runChild");
    // The check mode is handed the way to load the runtime.
    expect(source).toContain("loadRuntime");
    // It reads no .env and names no secret: it is handed none.
    expect(source).not.toMatch(
      /dotenv|DATABASE_URL|KILN_SECRET_KEY|BETTER_AUTH_SECRET|API_KEY/,
    );
    // Nothing of the app's is loaded but those two modules.
    const others = [...source.matchAll(/src\/[\w/.-]+\.(ts|mjs|js)/g)]
      .map((match) => match[0])
      .filter(
        (path) =>
          path !== "src/server/cutout/birefnet.ts" &&
          path !== "src/server/cutout/child-main.ts",
      );
    expect(others).toEqual([]);
    expect(source).not.toMatch(/["']@\//);
  });

  it("the real entry loads under plain node with the runner's environment: with no model path it says so and ends with 2", () => {
    expect(existsSync(ENTRY)).toBe(true);
    const ended = spawnSync(process.execPath, [ENTRY], {
      env: runnerEnv(),
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(ended.status).toBe(2);
    expect(ended.stderr.trim()).not.toBe("");
    expect(ended.stdout).toBe("");
  });

  it("started as the runner starts it, the real entry waits for its photo", async () => {
    expect(existsSync(ENTRY)).toBe(true);
    const work = workDir();
    try {
      const child = startEntry(work.modelPath);
      // Long enough to have failed on a module it could not load.
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(exited(child)).toBe(false);
      expect(child.pid !== undefined && alive(child.pid)).toBe(true);
      child.stdin?.end();
      await until(() => exited(child));
    } finally {
      work.remove();
    }
  });

  it("the real entry ends within 5 seconds once its parent's end of the line closes", async () => {
    expect(existsSync(ENTRY)).toBe(true);
    const work = workDir();
    try {
      const child = startEntry(work.modelPath);
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(exited(child)).toBe(false);

      // The server stopped, or crashed: nobody is left to answer.
      child.stdin?.end();
      expect(await until(() => exited(child), 5_000)).toBe(true);
      expect(child.pid !== undefined && alive(child.pid)).toBe(false);
      // It ended by itself, not on an answer and not on a signal.
      expect(child.signalCode).toBeNull();
      expect(child.exitCode).not.toBe(0);
    } finally {
      work.remove();
    }
  }, 10_000);

  it.skipIf(process.platform !== "linux")(
    "the real entry's oom_score_adj reads 1000",
    async () => {
      expect(existsSync(ENTRY)).toBe(true);
      const work = workDir();
      try {
        const child = startEntry(work.modelPath);
        const score = () => {
          try {
            return readFileSync(
              `/proc/${child.pid}/oom_score_adj`,
              "utf8",
            ).trim();
          } catch {
            return "";
          }
        };
        expect(await until(() => score() === "1000", 3_000)).toBe(true);
        // The server's own score is left as it was.
        expect(
          readFileSync("/proc/self/oom_score_adj", "utf8").trim(),
        ).not.toBe("1000");
        child.stdin?.end();
        await until(() => exited(child));
      } finally {
        work.remove();
      }
    },
  );
});
