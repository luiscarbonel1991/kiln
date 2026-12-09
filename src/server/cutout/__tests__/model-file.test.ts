import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, get as httpGet, type Server } from "node:http";
import type { get as httpsGet } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The cut-out model's file: fetched once from one pinned address, checked by
// size and sha256, and kept under its name. Nothing here reaches the network:
// `fetch` is a stub that answers small bytes, and the pinned file is stood in
// for by a small one with its real size and hash.
const MODULE = join(process.cwd(), "src/server/cutout/model-file.ts");

type ModelFile = typeof import("@/server/cutout/model-file");

const BYTES = new Uint8Array(4096).map((_, i) => (i * 31 + 7) % 256);
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

let dir = "";
// The lock and the "checked once" memory live in the module: each case gets
// its own.
let file: ModelFile;
let small: ModelFile["MODEL"];

const answers = (bytes: Uint8Array) =>
  vi.fn(
    async (_url: string | URL | Request) => new Response(Buffer.from(bytes)),
  );

const asFetch = (stub: unknown) => stub as typeof fetch;

const listing = () => (existsSync(dir) ? readdirSync(dir) : []);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "kiln-model-test-"));
  vi.resetModules();
  file = await import("@/server/cutout/model-file");
  small = { ...file.MODEL, bytes: BYTES.length, sha256: sha256(BYTES) };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the cut-out model's file", () => {
  it("the pinned model is one repository, revision, file, size and sha256", () => {
    expect(file.MODEL).toEqual({
      repository: "onnx-community/BiRefNet_lite-ONNX",
      revision: "de15b22ba131738a16dff04aab8bdf8dc32e3ac1",
      file: "onnx/model.onnx",
      url: "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx",
      bytes: 224_005_088,
      sha256:
        "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
      name: "birefnet-lite-de15b22.onnx",
    });
  });

  it("the folder is the one named, or .kiln/models where Kiln runs", () => {
    expect(file.modelsDir("/srv/models")).toBe("/srv/models");
    expect(file.modelsDir(undefined)).toBe(
      join(process.cwd(), ".kiln", "models"),
    );
    expect(file.modelsDir("")).toBe(join(process.cwd(), ".kiln", "models"));
  });

  it("it asks only the pinned address", async () => {
    const fetch = answers(BYTES);
    await file.ensureModel(dir, { fetch: asFetch(fetch), model: small });
    expect(fetch).toHaveBeenCalledOnce();
    const asked = fetch.mock.calls[0][0];
    expect(asked instanceof Request ? asked.url : String(asked)).toBe(
      "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx",
    );
  });

  it("a file that matches is written under a temporary name and then renamed", async () => {
    // The folder as it is while the second half of the file is on its way.
    let midway: string[] | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(BYTES.slice(0, 2048));
      },
      async pull(controller) {
        if (midway !== null) return controller.close();
        await new Promise((resolve) => setTimeout(resolve, 40));
        midway = listing();
        controller.enqueue(BYTES.slice(2048));
      },
    });
    const fetch = vi.fn(async () => new Response(body));
    const path = await file.ensureModel(dir, {
      fetch: asFetch(fetch),
      model: small,
    });

    expect(path).toBe(join(dir, "birefnet-lite-de15b22.onnx"));
    expect(midway).not.toBeNull();
    expect(midway).not.toContain("birefnet-lite-de15b22.onnx");
    expect(midway).toHaveLength(1);
    // Afterwards the folder holds the model and nothing else.
    expect(listing()).toEqual(["birefnet-lite-de15b22.onnx"]);
    expect(sha256(readFileSync(path))).toBe(small.sha256);
  });

  it("a folder that is not there yet is made", async () => {
    const nested = join(dir, "not", "yet");
    const path = await file.ensureModel(nested, {
      fetch: asFetch(answers(BYTES)),
      model: small,
    });
    expect(path).toBe(join(nested, "birefnet-lite-de15b22.onnx"));
    expect(existsSync(path)).toBe(true);
  });

  it("a file with another hash is deleted and reported as not the expected file", async () => {
    const other = BYTES.slice().reverse();
    expect(other).toHaveLength(small.bytes);
    await expect(
      file.ensureModel(dir, { fetch: asFetch(answers(other)), model: small }),
    ).rejects.toMatchObject({ code: "model-mismatch" });
    expect(listing()).toEqual([]);
  });

  it("a file of another size is deleted the same way", async () => {
    for (const wrong of [
      BYTES.slice(0, 1000),
      new Uint8Array([...BYTES, 1, 2, 3]),
    ]) {
      vi.resetModules();
      const fresh: ModelFile = await import("@/server/cutout/model-file");
      await expect(
        fresh.ensureModel(dir, {
          fetch: asFetch(answers(wrong)),
          model: small,
        }),
      ).rejects.toMatchObject({ code: "model-mismatch" });
      expect(listing()).toEqual([]);
    }
  });

  it("after a file that did not match, the next try fetches again", async () => {
    await expect(
      file.ensureModel(dir, {
        fetch: asFetch(answers(BYTES.slice(0, 10))),
        model: small,
      }),
    ).rejects.toMatchObject({ code: "model-mismatch" });
    const fetch = answers(BYTES);
    await file.ensureModel(dir, { fetch: asFetch(fetch), model: small });
    expect(fetch).toHaveBeenCalledOnce();
    expect(listing()).toEqual(["birefnet-lite-de15b22.onnx"]);
  });

  it("a file already there and matching is never fetched again", async () => {
    writeFileSync(join(dir, "birefnet-lite-de15b22.onnx"), BYTES);
    const fetch = answers(BYTES);
    const deps = { fetch: asFetch(fetch), model: small };
    expect(await file.ensureModel(dir, deps)).toBe(
      join(dir, "birefnet-lite-de15b22.onnx"),
    );
    await file.ensureModel(dir, deps);
    expect(fetch).not.toHaveBeenCalled();

    // Nor after Kiln fetched it itself, in this process or the next.
    rmSync(join(dir, "birefnet-lite-de15b22.onnx"));
    vi.resetModules();
    const first: ModelFile = await import("@/server/cutout/model-file");
    await first.ensureModel(dir, deps);
    await first.ensureModel(dir, deps);
    vi.resetModules();
    const restarted: ModelFile = await import("@/server/cutout/model-file");
    await restarted.ensureModel(dir, deps);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("a file there with the right size and the wrong contents is fetched again, not trusted", async () => {
    writeFileSync(
      join(dir, "birefnet-lite-de15b22.onnx"),
      BYTES.slice().reverse(),
    );
    const fetch = answers(BYTES);
    const path = await file.ensureModel(dir, {
      fetch: asFetch(fetch),
      model: small,
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(sha256(readFileSync(path))).toBe(small.sha256);
  });

  it("two cut-outs starting together fetch once", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return new Response(BYTES);
    });
    const deps = { fetch: asFetch(fetch), model: small };
    const [one, two] = await Promise.all([
      file.ensureModel(dir, deps),
      file.ensureModel(dir, deps),
    ]);
    expect(one).toBe(two);
    expect(fetch).toHaveBeenCalledOnce();
    expect(listing()).toEqual(["birefnet-lite-de15b22.onnx"]);
  });

  it("with no network it reports that the model could not be fetched and leaves nothing behind", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(
      file.ensureModel(dir, { fetch: asFetch(offline), model: small }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(listing()).toEqual([]);

    // An address that answers, but not with the file.
    vi.resetModules();
    const fresh: ModelFile = await import("@/server/cutout/model-file");
    const down = vi.fn(async () => new Response("no", { status: 503 }));
    await expect(
      fresh.ensureModel(dir, { fetch: asFetch(down), model: small }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(listing()).toEqual([]);
  });

  it("a connection that drops midway is could not fetch, and the half file is gone", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(BYTES.slice(0, 2048));
      },
      pull(controller) {
        controller.error(new Error("socket hang up"));
      },
    });
    await expect(
      file.ensureModel(dir, {
        fetch: asFetch(vi.fn(async () => new Response(body))),
        model: small,
      }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(listing()).toEqual([]);
  });

  it("the panel's check is by size alone: the pinned size is present, anything else is not", async () => {
    expect(await file.modelPresent(dir)).toBe(false);
    expect(await file.modelPresent(join(dir, "nowhere"))).toBe(false);
    const path = join(dir, "birefnet-lite-de15b22.onnx");
    writeFileSync(path, BYTES);
    expect(await file.modelPresent(dir)).toBe(false);
    // A sparse file of the pinned size: no 224 MB are written or read.
    truncateSync(path, 224_005_088);
    expect(await file.modelPresent(dir)).toBe(true);
  });

  it("the command prints the size and the path, and ends with 0 when the file is already there", async () => {
    writeFileSync(join(dir, "birefnet-lite-de15b22.onnx"), BYTES);
    const fetch = answers(BYTES);
    const lines: string[] = [];
    const code = await file.runModelCommand(dir, {
      fetch: asFetch(fetch),
      model: small,
      print: (line: string) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    const said = lines.join("\n");
    expect(said).toContain(join(dir, "birefnet-lite-de15b22.onnx"));
    // The size in bytes, however its thousands are set apart.
    expect(said.replace(/[,.   ]/g, "")).toContain("4096");
  });

  it("the command fetches a missing file with the same check, and ends with 0", async () => {
    const fetch = answers(BYTES);
    const lines: string[] = [];
    const code = await file.runModelCommand(dir, {
      fetch: asFetch(fetch),
      model: small,
      print: (line: string) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(listing()).toEqual(["birefnet-lite-de15b22.onnx"]);
    expect(lines.join("\n")).toContain(join(dir, "birefnet-lite-de15b22.onnx"));
  });

  it("the command ends with 1 and says why when the file cannot be fetched", async () => {
    const lines: string[] = [];
    const print = (line: string) => lines.push(line);
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(
      await file.runModelCommand(dir, {
        fetch: asFetch(offline),
        model: small,
        print,
      }),
    ).toBe(1);
    expect(lines.join("\n")).toMatch(/could not fetch/i);
    expect(listing()).toEqual([]);

    vi.resetModules();
    const fresh: ModelFile = await import("@/server/cutout/model-file");
    lines.length = 0;
    expect(
      await fresh.runModelCommand(dir, {
        fetch: asFetch(answers(BYTES.slice(0, 9))),
        model: small,
        print,
      }),
    ).toBe(1);
    expect(lines.join("\n")).toMatch(/not the expected file/i);
    expect(listing()).toEqual([]);
  });

  it("the module imports only Node's own modules, so the script can load it unbuilt", () => {
    const source = readFileSync(MODULE, "utf8");
    const imported = [
      ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
      ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
      ...source.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
    ].map((match) => match[1]);
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.filter((name) => !name.startsWith("node:"))).toEqual([]);
  });

  it("Node loads the module from a script with no build step", () => {
    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(MODULE)}); console.log(m.MODEL.sha256, typeof m.ensureModel, typeof m.runModelCommand);`,
      ],
      {
        encoding: "utf8",
        // Only PATH, on purpose: the script runs outside Next's environment.
        env: { PATH: process.env.PATH ?? "" } as unknown as NodeJS.ProcessEnv,
      },
    );
    expect(out.trim()).toBe(
      "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333 function function",
    );
  });

  it("the cutout:model command runs that module through a script of its own", () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts["cutout:model"]).toBe("node scripts/cutout-model.mjs");
    const script = readFileSync(
      join(process.cwd(), "scripts/cutout-model.mjs"),
      "utf8",
    );
    expect(script).toContain("src/server/cutout/model-file.ts");
    expect(script).toContain("runModelCommand");
    expect(script).not.toMatch(/huggingface|createHash/);
  });
});

// Inside the server the global fetch is Next's, which may keep a whole
// answer in memory for its caches; 224 MB held that way ended the process.
// So the model is asked for with Node's own https. Here a server on this
// machine stands in for the pinned host and for the one it redirects to.
describe("the cut-out model's own request", () => {
  const PINNED_PATH =
    "/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx";
  let server: Server;
  let asked: string[] = [];
  // Where the pinned address sends the request on.
  let sendsTo = "https://files.example.test/the-file";
  const globalFetch = vi.fn(async () => {
    throw new Error("the global fetch was asked for the model");
  });

  // https.get, answered by the local server whatever host was asked.
  const get = ((url: URL, options: object, onAnswer: () => void) => {
    asked.push(url.href);
    const { port } = server.address() as AddressInfo;
    return httpGet(
      `http://127.0.0.1:${port}${url.pathname}`,
      options,
      onAnswer,
    );
  }) as unknown as typeof httpsGet;

  beforeEach(async () => {
    asked = [];
    sendsTo = "https://files.example.test/the-file";
    globalFetch.mockClear();
    vi.stubGlobal("fetch", globalFetch);
    server = createServer((request, response) => {
      if (request.url === PINNED_PATH) {
        response.writeHead(302, { location: sendsTo }).end();
      } else if (request.url === "/the-file") {
        response.writeHead(200).end(Buffer.from(BYTES));
      } else if (request.url === "/round") {
        response.writeHead(302, { location: "/round" }).end();
      } else {
        response.writeHead(404).end("no");
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await new Promise((resolve) => server.close(resolve));
  });

  it("the file comes through Node's https, redirect followed, and the global fetch is never asked", async () => {
    const path = await file.ensureModel(dir, { get, model: small });
    expect(sha256(readFileSync(path))).toBe(small.sha256);
    expect(asked).toEqual([
      `https://huggingface.co${PINNED_PATH}`,
      "https://files.example.test/the-file",
    ]);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(listing()).toEqual(["birefnet-lite-de15b22.onnx"]);
  });

  it("the module never calls the global fetch", () => {
    const source = readFileSync(MODULE, "utf8");
    const calls = [...source.matchAll(/(\S*)\bfetch\s*\(/g)].map(
      (match) => match[1],
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((before) => !before.endsWith("deps."))).toEqual([]);
    expect(source).not.toMatch(/globalThis/);
  });

  it("a redirect to an address that is not https is not followed", async () => {
    sendsTo = "http://files.example.test/the-file";
    await expect(
      file.ensureModel(dir, { get, model: small }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(asked).toEqual([`https://huggingface.co${PINNED_PATH}`]);
    expect(listing()).toEqual([]);
  });

  it("redirects that never end are given up on", async () => {
    sendsTo = "/round";
    await expect(
      file.ensureModel(dir, { get, model: small }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(asked.length).toBeLessThan(10);
    expect(listing()).toEqual([]);
  });

  it("an answer that is not the file is could not fetch", async () => {
    sendsTo = "/nothing-here";
    await expect(
      file.ensureModel(dir, { get, model: small }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(listing()).toEqual([]);
  });

  it("a host that cannot be reached is could not fetch", async () => {
    await new Promise((resolve) => server.close(resolve));
    await expect(
      file.ensureModel(dir, { get, model: small }),
    ).rejects.toMatchObject({ code: "model-unreachable" });
    expect(listing()).toEqual([]);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
  });
});

// A process that dies mid-fetch leaves its temporary file. No fetch lasts
// longer than its limit (15 minutes), so a temporary file not written to for
// longer than that is nobody's and goes; a younger one may be another
// process's fetch and stays.
describe("the cut-out model's leftover temporary files", () => {
  const minutesAgo = (path: string, minutes: number) => {
    const then = new Date(Date.now() - minutes * 60_000);
    utimesSync(path, then, then);
  };
  const part = (id: string) =>
    join(dir, `.birefnet-lite-de15b22.onnx.${id}.part`);

  it("one left long ago is deleted before the next fetch, and one still young is not touched", async () => {
    writeFileSync(part("dead"), BYTES.slice(0, 100));
    minutesAgo(part("dead"), 20);
    writeFileSync(part("running"), BYTES.slice(0, 100));
    minutesAgo(part("running"), 10);

    await file.ensureModel(dir, {
      fetch: asFetch(answers(BYTES)),
      model: small,
    });
    expect(listing().sort()).toEqual(
      [
        ".birefnet-lite-de15b22.onnx.running.part",
        "birefnet-lite-de15b22.onnx",
      ].sort(),
    );
  });

  it("one left long ago is deleted too when the model is already in place", async () => {
    writeFileSync(join(dir, "birefnet-lite-de15b22.onnx"), BYTES);
    writeFileSync(part("dead"), BYTES.slice(0, 100));
    minutesAgo(part("dead"), 60);
    const fetch = answers(BYTES);
    await file.ensureModel(dir, { fetch: asFetch(fetch), model: small });
    expect(fetch).not.toHaveBeenCalled();
    expect(listing()).toEqual(["birefnet-lite-de15b22.onnx"]);
  });

  it("an old file that is not the model's temporary file is left alone", async () => {
    for (const name of [
      "notes.part",
      "other-model.onnx",
      ".other.onnx.x.part",
    ]) {
      writeFileSync(join(dir, name), "kept");
      minutesAgo(join(dir, name), 600);
    }
    await file.ensureModel(dir, {
      fetch: asFetch(answers(BYTES)),
      model: small,
    });
    expect(listing().sort()).toEqual(
      [
        ".other.onnx.x.part",
        "birefnet-lite-de15b22.onnx",
        "notes.part",
        "other-model.onnx",
      ].sort(),
    );
  });
});
