import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { join } from "node:path";
import { Readable } from "node:stream";

// The cut-out model's file on this machine: fetched once from one pinned
// address, checked by size and sha256, and kept under its own name.
//
// `pnpm cutout:model` (scripts/cutout-model.mjs) loads this file as it is,
// through Node's own type stripping. So it imports only node: modules and
// uses only syntax Node can erase (no enum, no parameter property, no path
// alias); a test holds it to that. Its failures are therefore plain errors
// with a `code`; where the segmenter is picked they become CutoutFailure.
//
// The file is asked for with Node's own https, never the global fetch: inside
// the server that one is Next's, which may keep a whole answer in memory for
// its caches (in development it does, for every fetch made under a request),
// and this answer is 224 MB.
//
// The folder is whatever KILN_MODELS_DIR says, so the build cannot know it:
// each path made from it tells the bundler not to trace it.

const REPOSITORY = "onnx-community/BiRefNet_lite-ONNX";
const REVISION = "de15b22ba131738a16dff04aab8bdf8dc32e3ac1";
const FILE = "onnx/model.onnx";

export const MODEL = {
  repository: REPOSITORY,
  revision: REVISION,
  file: FILE,
  url: `https://huggingface.co/${REPOSITORY}/resolve/${REVISION}/${FILE}`,
  bytes: 224_005_088,
  sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
  name: "birefnet-lite-de15b22.onnx",
};

export type ModelFile = typeof MODEL;

export type ModelFailureCode = "model-unreachable" | "model-mismatch";

export interface ModelDeps {
  // A stand-in for the whole request (the tests answer through it). Left
  // out, the file is asked for through `get`.
  fetch?: typeof fetch;
  // Node's https.get, or a stand-in for it.
  get?: typeof httpsGet;
  model?: ModelFile;
  // How long the whole fetch may take.
  timeoutMs?: number;
}

const FETCH_LIMIT_MS = 15 * 60_000;
const MAX_REDIRECTS = 5;
// How much older than the longest fetch a temporary file must be before it
// is taken for one left by a process that died.
const STALE_SLACK_MS = 60_000;

function failure(
  code: ModelFailureCode,
  message: string,
  cause?: unknown,
): Error & { code: ModelFailureCode } {
  return Object.assign(new Error(message, { cause }), { code });
}

export function modelFailureCode(error: unknown): ModelFailureCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "model-unreachable" || code === "model-mismatch"
    ? code
    : null;
}

export function modelsDir(value: string | undefined): string {
  return value || join(process.cwd(), ".kiln", "models");
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const found = await stat(path);
    return found.isFile() ? found.size : null;
  } catch {
    return null;
  }
}

// Whether the file is there at the pinned size. No hashing: this is for a
// page, to say whether the first cut-out will fetch; ensureModel is the
// check that counts.
export async function modelPresent(
  dir: string,
  model: ModelFile = MODEL,
): Promise<boolean> {
  return (
    (await sizeOf(join(/* turbopackIgnore: true */ dir, model.name))) ===
    model.bytes
  );
}

async function hashOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// The answer of one address as a stream that is read only as fast as it is
// written to disk. The pinned address sends the file from another host, so
// redirects are followed, a few and only to https.
async function streamed(
  get: typeof httpsGet,
  address: string,
  signal: AbortSignal,
): Promise<Response> {
  let url = new URL(address);
  for (let hop = 0; ; hop += 1) {
    if (url.protocol !== "https:") {
      throw new Error(`refused an address that is not https (${url.protocol})`);
    }
    const asked = url;
    const answer = await new Promise<IncomingMessage>((resolve, reject) => {
      get(asked, { signal, headers: { "user-agent": "node" } }, resolve).once(
        "error",
        reject,
      );
    });
    const status = answer.statusCode ?? 0;
    const location = answer.headers.location;
    if (status >= 300 && status < 400 && location) {
      answer.resume();
      if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
      url = new URL(location, asked);
      continue;
    }
    if (status !== 200) {
      answer.destroy();
      return new Response(null, {
        status: status >= 200 && status <= 599 ? status : 502,
      });
    }
    return new Response(Readable.toWeb(answer) as ReadableStream<Uint8Array>);
  }
}

// A temporary file outlives its call only when the process died mid-fetch.
// No fetch lasts longer than its limit, so one not written to for longer
// than that belongs to no fetch still running, here or in another process,
// and is deleted; a younger one is left alone.
async function removeStaleParts(
  dir: string,
  model: ModelFile,
  deps: ModelDeps,
): Promise<void> {
  const olderThan =
    Math.max(FETCH_LIMIT_MS, deps.timeoutMs ?? 0) + STALE_SLACK_MS;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(`.${model.name}.`) || !name.endsWith(".part")) {
      continue;
    }
    const path = join(/* turbopackIgnore: true */ dir, name);
    try {
      const found = await stat(path);
      if (Date.now() - found.mtimeMs > olderThan) {
        await rm(path, { force: true });
      }
    } catch {
      // Gone already, or not ours to delete: the fetch does not depend on it.
    }
  }
}

// Fetched to a temporary name in the same folder, hashed while it is
// written, and renamed only when size and hash are the pinned ones; the
// temporary file never outlives the call (only the process dying leaves it).
async function fetchModel(
  dir: string,
  model: ModelFile,
  deps: ModelDeps,
): Promise<string> {
  const path = join(/* turbopackIgnore: true */ dir, model.name);
  const temp = join(
    /* turbopackIgnore: true */ dir,
    `.${model.name}.${randomUUID()}.part`,
  );
  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(),
    deps.timeoutMs ?? FETCH_LIMIT_MS,
  );
  const unreachable = (why: string, cause?: unknown) =>
    failure(
      "model-unreachable",
      `could not fetch the cut-out model from ${model.url}: ${why}`,
      cause,
    );
  try {
    await mkdir(dir, { recursive: true });
    let response: Response;
    try {
      response = deps.fetch
        ? await deps.fetch(model.url, {
            signal: limit.signal,
            redirect: "follow",
          })
        : await streamed(deps.get ?? httpsGet, model.url, limit.signal);
    } catch (error) {
      throw unreachable(
        limit.signal.aborted ? "it took too long" : "no answer",
        error,
      );
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw unreachable(`it answered ${response.status}`);
    }

    const hash = createHash("sha256");
    let written = 0;
    const out = await open(temp, "wx");
    try {
      const reader = response.body.getReader();
      while (true) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (error) {
          throw unreachable(
            limit.signal.aborted
              ? "it took too long"
              : "the connection dropped",
            error,
          );
        }
        if (chunk.done) break;
        written += chunk.value.byteLength;
        // More than the pinned size is already not the file: stop there.
        if (written > model.bytes) {
          await reader.cancel().catch(() => {});
          break;
        }
        hash.update(chunk.value);
        await out.write(chunk.value);
      }
    } finally {
      await out.close();
    }

    if (written !== model.bytes || hash.digest("hex") !== model.sha256) {
      throw failure(
        "model-mismatch",
        `the file fetched from ${model.url} was not the expected file (size or sha256), so it was deleted`,
      );
    }
    await rename(temp, path);
    return path;
  } finally {
    clearTimeout(timer);
    await rm(temp, { force: true });
  }
}

async function checkedOrFetched(
  dir: string,
  model: ModelFile,
  deps: ModelDeps,
): Promise<string> {
  const path = join(/* turbopackIgnore: true */ dir, model.name);
  await removeStaleParts(dir, model, deps);
  if (
    (await sizeOf(path)) === model.bytes &&
    (await hashOf(path)) === model.sha256
  ) {
    return path;
  }
  return fetchModel(dir, model, deps);
}

// One promise per file in this process: callers that start together share
// one check and one fetch, and a file that passed is not hashed again. A
// failure is forgotten, so the next call tries again.
const ensured = new Map<string, Promise<string>>();

// The model's path, with the file there and checked. Rejects with a `code`:
// "model-unreachable" or "model-mismatch".
export function ensureModel(
  dir: string,
  deps: ModelDeps = {},
): Promise<string> {
  const model = deps.model ?? MODEL;
  const path = join(/* turbopackIgnore: true */ dir, model.name);
  const running = ensured.get(path);
  if (running) return running;
  const started = checkedOrFetched(dir, model, deps);
  ensured.set(path, started);
  started.catch(() => {
    if (ensured.get(path) === started) ensured.delete(path);
  });
  return started;
}

export interface ModelCommandDeps extends ModelDeps {
  print?: (line: string) => void;
}

// `pnpm cutout:model`: the same check and fetch as the first cut-out's, for
// a host that has a network now and will not later. Returns the exit code.
export async function runModelCommand(
  dir: string,
  deps: ModelCommandDeps = {},
): Promise<number> {
  const model = deps.model ?? MODEL;
  const print = deps.print ?? ((line: string) => console.log(line));
  const size = `${model.bytes.toLocaleString("en-US")} bytes`;
  if (!(await modelPresent(dir, model))) {
    print(`Fetching Kiln's cut-out model (${size}) from ${model.url}`);
  }
  try {
    const path = await ensureModel(dir, deps);
    print(`Kiln's cut-out model is in place: ${size} at ${path}`);
    return 0;
  } catch (error) {
    const code = modelFailureCode(error);
    if (code === "model-mismatch") {
      print(
        "The file Kiln fetched was not the expected file, so it was deleted. Try again.",
      );
    } else if (code === "model-unreachable") {
      print(
        "Kiln could not fetch its cut-out model. Run this where there is a network, or copy the file into the folder below.",
      );
    } else {
      print("Kiln could not keep its cut-out model on this disk.");
    }
    print(error instanceof Error ? error.message : String(error));
    print(`Folder: ${dir}`);
    return 1;
  }
}
