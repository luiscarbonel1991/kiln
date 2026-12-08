import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  AREA,
  PHOTO_BYTES,
  picture,
} from "@/server/cutout/__tests__/stand-ins/harness";

// The cut-out process's side of the line, with its streams in memory and a
// segmenter that is a function of the test's: no process, no model, no
// runtime. What it is handed here is what the entry file hands it for real.
const MODULE = join(process.cwd(), "src/server/cutout/child-main.ts");

interface ChildDeps {
  // The arguments after the script's own: the model's path, or --check.
  argv: string[];
  stdin: NodeJS.ReadableStream;
  // File descriptor 3: the answer and nothing else.
  answer: NodeJS.WritableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  segmentOnce(modelPath: string, rgb: Uint8Array): Promise<Uint8Array>;
  loadRuntime(): Promise<unknown>;
  exit(code: number): void;
  platform: NodeJS.Platform;
  // The one file it may write: its own out-of-memory score, on Linux.
  writeFile(path: string, data: string): void;
}

async function runChild(deps: ChildDeps): Promise<void> {
  const module: { runChild(deps: ChildDeps): unknown } = await import(
    "@/server/cutout/child-main"
  );
  await module.runChild(deps);
}

// A stream that keeps what was written, and lets each write take a moment,
// as a pipe that is not ready does.
function collector(delayMs = 0) {
  const chunks: Buffer[] = [];
  let landed = 0;
  const stream = new Writable({
    highWaterMark: 16 * 1024,
    write(chunk: Buffer, _encoding, done) {
      setTimeout(() => {
        chunks.push(Buffer.from(chunk));
        landed += chunk.length;
        done();
      }, delayMs);
    },
  });
  return {
    stream,
    bytes: () => Buffer.concat(chunks),
    text: () => Buffer.concat(chunks).toString("utf8"),
    landed: () => landed,
  };
}

// The answer as the runner reads it: one line of JSON, then the bytes.
function parsed(bytes: Buffer) {
  const end = bytes.indexOf(10);
  if (end < 0) return { line: null, rest: bytes };
  return {
    line: JSON.parse(bytes.subarray(0, end).toString("utf8")) as Record<
      string,
      unknown
    >,
    rest: bytes.subarray(end + 1),
  };
}

const coded = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

// One child on fakes. `ended` resolves with the first exit code.
function child(
  overrides: Partial<ChildDeps> = {},
  atExit: () => void = () => {},
) {
  const stdin = new PassThrough();
  const answer = collector();
  const stdout = collector();
  const stderr = collector();
  const exits: number[] = [];
  let finish: (code: number) => void = () => {};
  let broke: (error: unknown) => void = () => {};
  const ended = new Promise<number>((resolve, reject) => {
    finish = resolve;
    broke = reject;
  });
  ended.catch(() => {});
  const fakes = {
    argv: ["/models/birefnet-lite-de15b22.onnx"],
    stdin,
    answer: answer.stream,
    stdout: stdout.stream,
    stderr: stderr.stream,
    segmentOnce: vi.fn(async (_modelPath: string, rgb: Uint8Array) => {
      const mask = new Uint8Array(AREA);
      for (let i = 0; i < AREA; i++) mask[i] = rgb[i * 3];
      return mask;
    }),
    loadRuntime: vi.fn(async (): Promise<unknown> => ({})),
    exit: vi.fn((code: number) => {
      if (exits.length === 0) atExit();
      exits.push(code);
      finish(code);
    }),
    platform: "darwin" as NodeJS.Platform,
    writeFile: vi.fn((_path: string, _data: string) => {}),
  } satisfies ChildDeps;
  // An override is a fake too, so its calls read the same way.
  const deps = { ...fakes, ...overrides } as typeof fakes;
  // A module that is not there yet, or a throw: the case fails on it.
  runChild(deps).catch(broke);
  return { deps, stdin, answer, stdout, stderr, exits, ended };
}

// The photo, sent in pieces as a pipe delivers it.
function send(stdin: PassThrough, rgb: Uint8Array, upTo = rgb.length) {
  const bytes = Buffer.from(rgb.buffer, rgb.byteOffset, upTo);
  for (let at = 0; at < bytes.length; at += 500_000) {
    stdin.write(bytes.subarray(at, at + 500_000));
  }
}

describe("the cut-out process's side of the line", () => {
  it("it hands the segmenter the model's path and the photo's 3,145,728 bytes", async () => {
    const c = child();
    const rgb = picture(200, 40, 20);
    rgb.set([7, 8, 9], 0);
    send(c.stdin, rgb);
    expect(await c.ended).toBe(0);

    expect(c.deps.segmentOnce).toHaveBeenCalledOnce();
    const [modelPath, handed] = c.deps.segmentOnce.mock.calls[0];
    expect(modelPath).toBe("/models/birefnet-lite-de15b22.onnx");
    expect(handed).toHaveLength(PHOTO_BYTES);
    expect(Buffer.from(handed).equals(Buffer.from(rgb))).toBe(true);
  });

  it("it waits for the whole photo: the segmenter is not asked on a part of it", async () => {
    const c = child();
    const rgb = picture(200, 40, 20);
    send(c.stdin, rgb, PHOTO_BYTES - 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(c.deps.segmentOnce).not.toHaveBeenCalled();
    expect(c.exits).toEqual([]);

    c.stdin.write(Buffer.from([20]));
    expect(await c.ended).toBe(0);
    expect(c.deps.segmentOnce).toHaveBeenCalledOnce();
  });

  it("it answers one line, then the mask, and ends with 0 only after the answer has left", async () => {
    const slow = collector(5);
    let landedAtExit = -1;
    const c = child({ answer: slow.stream }, () => {
      landedAtExit = slow.landed();
    });
    send(c.stdin, picture(200, 40, 20));
    expect(await c.ended).toBe(0);

    const { line, rest } = parsed(slow.bytes());
    expect(line).toEqual({
      mask: AREA,
      peakRssKb: expect.any(Number),
      loadMs: expect.any(Number),
      runMs: expect.any(Number),
    });
    expect(Number(line?.peakRssKb)).toBeGreaterThan(0);
    expect(rest).toHaveLength(AREA);
    expect(new Set(rest)).toEqual(new Set([200]));
    // Every byte had left when it ended: a pipe is never cut short.
    expect(landedAtExit).toBe(slow.bytes().length);
    // Nothing of the answer goes to stdout, where the runtime may print.
    expect(c.stdout.bytes()).toHaveLength(0);
  });

  it("a runtime that would not load is answered as that, with no bytes", async () => {
    const c = child({
      segmentOnce: vi.fn(async () => {
        throw coded("runtime", "Cannot find module '../bin/napi-v6/binding'");
      }),
    });
    send(c.stdin, picture(1, 2, 3));
    expect(await c.ended).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.answer.text()).toBe('{"failed":"runtime"}\n');
  });

  it("an allocation failure is answered as out of memory", async () => {
    const c = child({
      segmentOnce: vi.fn(async () => {
        throw coded("memory", "Failed to allocate memory for requested buffer");
      }),
    });
    send(c.stdin, picture(1, 2, 3));
    expect(await c.ended).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.answer.text()).toBe('{"failed":"memory"}\n');
  });

  it("any other error ends it with 1 and no answer", async () => {
    const c = child({
      segmentOnce: vi.fn(async () => {
        throw new Error("the cut-out model answered something else");
      }),
    });
    send(c.stdin, picture(1, 2, 3));
    expect(await c.ended).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.answer.bytes()).toHaveLength(0);
    // Why, for the server's log.
    expect(c.stderr.text()).toContain("answered something else");
  });

  it("with no model path it says so and ends with 2 without loading anything", async () => {
    const c = child({ argv: [] });
    expect(await c.ended).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.stderr.text().trim()).not.toBe("");
    expect(c.deps.segmentOnce).not.toHaveBeenCalled();
    expect(c.deps.loadRuntime).not.toHaveBeenCalled();
    expect(c.answer.bytes()).toHaveLength(0);
  });

  it("the line closing before the photo has arrived ends the process, and nothing is loaded", async () => {
    const c = child();
    send(c.stdin, picture(1, 2, 3), 1_000_000);
    c.stdin.end();
    expect(await c.ended).toBe(3);
    expect(c.deps.segmentOnce).not.toHaveBeenCalled();
    expect(c.answer.bytes()).toHaveLength(0);
  });

  it("the line closing while the segmenter runs ends the process without an answer", async () => {
    let release: (mask: Uint8Array) => void = () => {};
    const c = child({
      segmentOnce: vi.fn(
        () =>
          new Promise<Uint8Array>((resolve) => {
            release = resolve;
          }),
      ),
    });
    send(c.stdin, picture(1, 2, 3));
    await vi.waitFor(() => expect(c.deps.segmentOnce).toHaveBeenCalled());
    expect(c.exits).toEqual([]);

    // The server stopped, or crashed: nobody is left to answer.
    c.stdin.end();
    expect(await c.ended).toBe(3);
    expect(c.exits[0]).toBe(3);
    release(new Uint8Array(AREA));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.answer.bytes()).toHaveLength(0);
  });

  it("on Linux it asks to be the first killed, before anything else", async () => {
    const order: string[] = [];
    const c = child({
      platform: "linux",
      writeFile: vi.fn(() => {
        order.push("score");
      }),
      segmentOnce: vi.fn(async () => {
        order.push("segment");
        return new Uint8Array(AREA);
      }),
    });
    send(c.stdin, picture(1, 2, 3));
    expect(await c.ended).toBe(0);
    expect(c.deps.writeFile.mock.calls).toEqual([
      ["/proc/self/oom_score_adj", "1000"],
    ]);
    expect(order).toEqual(["score", "segment"]);
  });

  it("a refused write is ignored and the cut-out goes on", async () => {
    const c = child({
      platform: "linux",
      writeFile: vi.fn(() => {
        throw coded("EACCES", "permission denied, open oom_score_adj");
      }),
    });
    send(c.stdin, picture(200, 40, 20));
    expect(await c.ended).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(parsed(c.answer.bytes()).rest).toHaveLength(AREA);
  });

  it("elsewhere it writes nothing", async () => {
    for (const platform of ["darwin", "win32"] as const) {
      const c = child({ platform });
      send(c.stdin, picture(1, 2, 3));
      expect(await c.ended).toBe(0);
      expect(c.deps.writeFile).not.toHaveBeenCalled();
    }
  });

  it("asked to check, it loads the runtime, says so and ends with 0 without reading a photo", async () => {
    const c = child({ argv: ["--check"] });
    expect(await c.ended).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.deps.loadRuntime).toHaveBeenCalledOnce();
    expect(c.deps.segmentOnce).not.toHaveBeenCalled();
    expect(c.stdout.text().trim().split("\n")).toHaveLength(1);
    expect(c.stdout.text().trim()).not.toBe("");
    expect(c.answer.bytes()).toHaveLength(0);
  });

  it("a runtime that will not load ends the check with 1 and its reason", async () => {
    const c = child({
      argv: ["--check"],
      loadRuntime: vi.fn(async () => {
        throw new Error("no binary for darwin/x64");
      }),
    });
    expect(await c.ended).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.stdout.text() + c.stderr.text()).toContain(
      "no binary for darwin/x64",
    );
  });

  it("the module imports only Node's own modules, so the entry can load it unbuilt", () => {
    const source = readFileSync(MODULE, "utf8");
    const imported = [
      ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
      ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
      ...source.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
    ].map((match) => match[1]);
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.filter((name) => !name.startsWith("node:"))).toEqual([]);
    // It is handed no secret and reads none.
    expect(source).not.toMatch(
      /DATABASE_URL|KILN_SECRET_KEY|BETTER_AUTH_SECRET|API_KEY/,
    );
  });

  it("Node loads the module from a script with no build step", () => {
    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(MODULE)}); console.log(typeof m.runChild);`,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        // Only PATH, on purpose: the child runs outside Next's environment.
        env: { PATH: process.env.PATH ?? "" } as unknown as NodeJS.ProcessEnv,
      },
    );
    expect(out.trim()).toBe("function");
  });
});
