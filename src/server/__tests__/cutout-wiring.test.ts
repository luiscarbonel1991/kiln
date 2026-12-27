import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  CHILD_ENV,
  childEnvKeys,
  ENTRY_PATH,
  flatPhoto,
  greys,
  pngHeader,
  type StandIn,
  standIn,
  until,
  workDir,
} from "@/server/cutout/__tests__/stand-ins/harness";
import type { ClaimedCutout } from "@/server/cutout-repository";

// The server's own cut-out loop (ensureCutoutWorker) as it is wired, with
// every Node process it starts watched: which file it runs, with what
// environment, and how many are alive at once. The process it starts is
// swapped for a stand-in script, so no model is read; the repository is a
// record of calls and storage is in memory.
const world = vi.hoisted(() => ({
  database: true,
  mode: "local" as "local" | "fake" | "off",
  modelPath: "",
  // The stand-ins the next children run in place of the real entry, in
  // order; the last one serves the rest.
  standIns: [] as string[],
  started: [] as {
    entry: string;
    args: string[];
    options: Record<string, unknown>;
    child: ChildProcess;
    startedAt: number;
    exitedAt: number | null;
  }[],
  stored: [] as Uint8Array[],
  photo: new Uint8Array(),
  // The provider key in reach each time a row's photo is read or its mask
  // stored.
  keysInReach: [] as (string | undefined)[],
}));

vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  type Start = (...params: unknown[]) => ChildProcess;
  // Every Node process started is noted, and the script it was to run is
  // swapped for a stand-in. Anything else (ImageMagick) is left alone.
  const spawn: Start = (command, ...rest) => {
    const args = Array.isArray(rest[0]) ? (rest[0] as string[]) : [];
    const options = ((Array.isArray(rest[0]) ? rest[1] : rest[0]) ??
      {}) as Record<string, unknown>;
    const node =
      command === process.execPath || /(^|\/)node$/.test(String(command));
    const at = args.findIndex((arg) => !arg.startsWith("-"));
    if (!node || at < 0) return (real.spawn as Start)(command, ...rest);
    const next =
      world.standIns[Math.min(world.started.length, world.standIns.length - 1)];
    const child = (real.spawn as Start)(
      command,
      args.map((arg, index) => (index === at ? next : arg)),
      options,
    );
    const one = {
      entry: args[at],
      args: args.filter((_arg, index) => index !== at),
      options,
      child,
      startedAt: performance.now(),
      exitedAt: null as number | null,
    };
    world.started.push(one);
    child.once("exit", () => {
      one.exitedAt = performance.now();
    });
    return child;
  };
  // The other way to start a Node process is not the plan's, and is noted
  // just the same: it would be a second process nobody counted.
  const fork: Start = (modulePath, ...rest) => {
    const child = (real.fork as Start)(modulePath, ...rest);
    world.started.push({
      entry: String(modulePath),
      args: [],
      options: {},
      child,
      startedAt: performance.now(),
      exitedAt: null,
    });
    return child;
  };
  const mocked = { ...real, fork, spawn };
  return { ...mocked, default: mocked };
});

const repository = vi.hoisted(() => ({
  claimCutouts: vi.fn(async (): Promise<unknown[]> => []),
  renewCutoutLease: vi.fn(async () => true),
  completeCutout: vi.fn(
    async (_id: string, _token: string, _maskUrl: string) => true,
  ),
  failCutout: vi.fn(async (_id: string, _token: string, _code: string) => true),
  requeueExpiredCutouts: vi.fn(async () => 0),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  hasDatabase: () => world.database,
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => world.mode,
  currentSegmenterId: () =>
    world.mode === "off"
      ? null
      : world.mode === "fake"
        ? "fake"
        : "birefnet-lite@de15b22",
}));
vi.mock("@/server/cutout-repository", async (original) => ({
  ...(await original<typeof import("@/server/cutout-repository")>()),
  ...repository,
}));
// The model's file is "there": nothing is fetched, and nothing reads it.
vi.mock("@/server/cutout/model-file", async (original) => ({
  ...(await original<typeof import("@/server/cutout/model-file")>()),
  ensureModel: async () => world.modelPath,
}));
vi.mock("@/providers/asset-bytes", async (original) => {
  const { currentProviderKeys } = await import("@/providers/keys");
  return {
    ...(await original<typeof import("@/providers/asset-bytes")>()),
    fetchAsset: async () => {
      world.keysInReach.push(currentProviderKeys().openai);
      return {
        bytes: Buffer.from(world.photo),
        base64: "",
        mime: "image/png",
      };
    },
    storeAsset: async (bytes: Uint8Array, _mime: string, prefix: string) => {
      world.keysInReach.push(currentProviderKeys().openai);
      world.stored.push(new Uint8Array(bytes));
      return `https://storage.test/${prefix}/${world.stored.length}.png`;
    },
  };
});
// A studio's saved keys, without a database: each studio has one of its own.
vi.mock("@/server/provider-keys", async (original) => {
  const { withProviderKeys } = await import("@/providers/keys");
  const keysOf = (makerId: string) => ({ openai: `key-of-${makerId}` });
  return {
    ...(await original<typeof import("@/server/provider-keys")>()),
    withMakerKeys: <T>(maker: { id: string }, work: () => Promise<T>) =>
      withProviderKeys(keysOf(maker.id), work),
    withStarterKeys: <T>(
      job: { makerId: string },
      work: (starter: "here" | "left") => Promise<T>,
    ) => withProviderKeys(keysOf(job.makerId), () => work("here")),
  };
});
// The real runtime is never loaded in the server's process: a case that
// reached it would throw.
const runtime = vi.hoisted(() => ({ loads: 0 }));
vi.mock("onnxruntime-node", () => {
  runtime.loads++;
  throw new Error("the server's process loaded the cut-out runtime");
});

const claimed = (id: string): ClaimedCutout => ({
  id: `row-${id}-7f3a`,
  leaseToken: `t-${id}`,
  attempt: 1,
  makerId: `maker-of-${id}-91c2`,
  productId: `product-${id}-55d0`,
  photoUrl: `https://storage.test/products/${id}-e4b8.png`,
});

describe("the server's cut-out loop and the processes it starts", () => {
  const globals = globalThis as Record<string, unknown>;
  let work = workDir();
  let made: ({ stop(): void } | null)[] = [];
  let queue: ClaimedCutout[] = [];

  const ensure = async () => {
    const { ensureCutoutWorker } = await import("@/server/cutout-worker");
    const loop = ensureCutoutWorker();
    made.push(loop);
    return loop;
  };
  const children = (...names: StandIn[]) => {
    world.standIns = names.map(standIn);
  };
  const closed = () =>
    repository.completeCutout.mock.calls.length +
    repository.failCutout.mock.calls.length;

  // The loop's modules take seconds to load the first time on a busy machine:
  // here, with a limit of its own, and not in the first case. Each case still
  // evaluates its own copy.
  beforeAll(async () => {
    await import("@/server/cutout-worker");
    vi.resetModules();
  }, 30_000);

  beforeEach(() => {
    work = workDir();
    world.database = true;
    world.mode = "local";
    world.modelPath = work.modelPath;
    world.started = [];
    world.stored = [];
    world.keysInReach = [];
    world.photo = flatPhoto("120x80", "#C82814");
    runtime.loads = 0;
    children("answers");
    queue = [];
    for (const fake of Object.values(repository)) fake.mockClear();
    // Whichever loop asks is handed the oldest row left.
    repository.claimCutouts.mockImplementation(async () => queue.splice(0, 1));
  });

  afterEach(() => {
    for (const loop of made) loop?.stop();
    made = [];
    for (const one of world.started) one.child.kill("SIGKILL");
    for (const key of Object.keys(globals).filter((name) =>
      /cutout/i.test(name),
    )) {
      delete globals[key];
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
    work.remove();
  });

  it("on the stand-in, a cut-out is made in the server's process and no other process is started", async () => {
    world.mode = "fake";
    queue = [claimed("a")];
    const loop = await ensure();
    loop?.wake();
    expect(await until(() => closed() === 1)).toBe(true);

    expect(repository.failCutout).not.toHaveBeenCalled();
    expect(repository.completeCutout).toHaveBeenCalledOnce();
    expect(world.started).toEqual([]);
    expect(runtime.loads).toBe(0);
  });

  it("a row woken from inside another studio's request never runs within that studio's keys", async () => {
    const { withProviderKeys } = await import("@/providers/keys");
    world.mode = "fake";
    const [first, second] = [claimed("a"), claimed("b")];
    // The loop is up and has found nothing to do.
    const loop = await ensure();
    expect(
      await until(() => repository.claimCutouts.mock.calls.length > 0),
    ).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Someone of another studio asks for a cut-out: the action reaches for
    // the loop and wakes it inside their request, with their keys in reach.
    const theirs = "key-of-the-studio-that-asked";
    queue = [first, second];
    await withProviderKeys({ openai: theirs }, async () => {
      expect(await ensure()).toBe(loop);
      loop?.wake();
    });
    expect(await until(() => closed() === 2)).toBe(true);

    expect(repository.failCutout).not.toHaveBeenCalled();
    // Each row's photo was read and its mask stored.
    expect(world.keysInReach).toHaveLength(4);
    expect(world.keysInReach).not.toContain(theirs);
    // A key in reach, if any, is the row's own studio's.
    const [a1, a2, b1, b2] = world.keysInReach;
    for (const key of [a1, a2]) {
      expect([undefined, `key-of-${first.makerId}`]).toContain(key);
    }
    for (const key of [b1, b2]) {
      expect([undefined, `key-of-${second.makerId}`]).toContain(key);
    }
  });

  it("restarting the loop on new code adds no listener for the server's end each time", async () => {
    world.mode = "fake";
    await ensure();
    const afterFirst = process.listenerCount("SIGTERM");
    for (let reload = 0; reload < 4; reload++) {
      vi.resetModules();
      expect(await ensure()).not.toBeNull();
    }
    expect(process.listenerCount("SIGTERM")).toBe(afterFirst);
  });

  it("told to end, the server starts no cut-out that waits for its turn, whichever code started the loop, and writes nothing for it", async () => {
    const before = process.listeners("SIGTERM");
    const told = () =>
      process.listeners("SIGTERM").filter((one) => !before.includes(one));
    try {
      await ensure();
      vi.resetModules();
      const { mountTurn } = await import("@/server/local-turns");
      const mounting = mountTurn();
      expect(mounting).not.toBeNull();
      queue = [claimed("a")];
      const loop = await ensure();
      loop?.wake();
      expect(await until(() => world.keysInReach.length === 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(told()).toHaveLength(1);
      for (const listener of told()) {
        (listener as (signal: string) => void)("SIGTERM");
      }
      mounting?.("none");
      await loop?.idle();
      expect(world.started).toEqual([]);
      expect(closed()).toBe(0);
    } finally {
      for (const one of told()) process.removeListener("SIGTERM", one);
      delete globals.kilnLocalTurns;
    }
  });

  it("with cut-outs off there is no loop and no process is started", async () => {
    world.mode = "off";
    queue = [claimed("a")];
    expect(await ensure()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(repository.claimCutouts).not.toHaveBeenCalled();
    expect(world.started).toEqual([]);
  });

  it("on the local model, one process is started for a cut-out, from the entry file under the app's root, and the server's process never loads the runtime", async () => {
    const row = claimed("a");
    queue = [row];
    const loop = await ensure();
    loop?.wake();
    expect(await until(() => closed() === 1)).toBe(true);

    expect(repository.failCutout).not.toHaveBeenCalled();
    expect(world.started).toHaveLength(1);
    expect(ENTRY_PATH).toBe("scripts/cutout-child.mjs");
    expect(world.started[0].entry).toBe(join(process.cwd(), ENTRY_PATH));
    expect(runtime.loads).toBe(0);

    // What the child answered is the mask that was stored and closed the row.
    expect(world.stored).toHaveLength(1);
    expect(pngHeader(world.stored[0])).toMatchObject({
      width: 120,
      height: 80,
    });
    expect(greys(world.stored[0])).toEqual(new Set([200]));
    expect(repository.completeCutout.mock.calls).toEqual([
      [row.id, row.leaseToken, "https://storage.test/masks/1.png"],
    ]);
    // And once the loop has nothing left, that process is gone.
    expect(await until(() => world.started[0].exitedAt !== null)).toBe(true);
  });

  it("the process it starts is given a short environment of its own, none of the server's flags, and nothing about the row", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://kiln:not-a-password@localhost:5444/kiln_test",
    );
    vi.stubEnv("BETTER_AUTH_SECRET", "not-a-real-auth-secret");
    vi.stubEnv("OPENAI_API_KEY", "sk-test-not-a-key");
    vi.stubEnv("NODE_OPTIONS", "--max-old-space-size=4096");
    const row = claimed("a");
    queue = [row];
    const loop = await ensure();
    loop?.wake();
    expect(await until(() => closed() === 1)).toBe(true);

    expect(world.started).toHaveLength(1);
    const { args, options } = world.started[0];
    // An environment made for it, never the server's own handed down.
    expect(options.env).toBeDefined();
    expect(options.env).not.toBe(process.env);
    const keys = childEnvKeys((options.env ?? {}) as Record<string, unknown>);
    expect(keys.filter((key) => !CHILD_ENV.includes(key))).toEqual([]);
    // The model's path is its one argument; no shell.
    // One flag of the runner's own (no warning about a typeless package on
    // every start), and none handed down.
    expect(args).toEqual([
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      work.modelPath,
    ]);
    expect(options.shell ?? false).toBe(false);
    expect(options.execArgv ?? []).toEqual([]);
    // Four pipes: the photo in, the log out twice, the answer on its own.
    expect(options.stdio).toEqual(["pipe", "pipe", "pipe", "pipe"]);

    const said = JSON.stringify({ args, env: options.env });
    for (const hidden of [
      "not-a-password",
      "not-a-real-auth-secret",
      "sk-test-not-a-key",
      "max-old-space-size",
      process.env.KILN_SECRET_KEY ?? "",
      row.id,
      row.makerId,
      row.productId,
      row.photoUrl,
    ]) {
      expect(said).not.toContain(hidden);
    }
  });

  it("the server's log gives a cut-out's seconds and the peak memory of its process", async () => {
    const lines: string[] = [];
    for (const level of ["info", "log", "warn"] as const) {
      vi.spyOn(console, level).mockImplementation((...said: unknown[]) => {
        lines.push(said.map(String).join(" "));
      });
    }
    queue = [claimed("a")];
    const loop = await ensure();
    loop?.wake();
    expect(await until(() => closed() === 1)).toBe(true);
    expect(repository.completeCutout).toHaveBeenCalledOnce();

    // The stand-in reports a peak of 8,388,608 kB. One line gives the
    // seconds and that peak, in whatever unit it likes.
    const line = lines.find(
      (said) =>
        /\d+(\.\d+)? ?(s|sec|seconds?)\b/.test(said) &&
        /\d+(\.\d+)? ?(GB|GiB|MB|MiB|kB|KB)\b/.test(said),
    );
    expect(line, lines.join("\n")).toBeDefined();
    // The log is the only place it goes: nothing of it closes the row.
    expect(JSON.stringify(repository.completeCutout.mock.calls)).not.toMatch(
      /8388608|GB|MB/,
    );
  });

  it("a child that dies fails its row and the loop goes on to the next, in the server's own wiring", async () => {
    children("kills-itself", "answers");
    const [first, second] = [claimed("a"), claimed("b")];
    queue = [first, second];
    const loop = await ensure();
    loop?.wake();
    expect(await until(() => closed() === 2)).toBe(true);

    expect(repository.failCutout.mock.calls).toEqual([
      [first.id, first.leaseToken, "memory"],
    ]);
    expect(repository.completeCutout.mock.calls.map((call) => call[0])).toEqual(
      [second.id],
    );
    expect(world.started).toHaveLength(2);
  });

  it("a loop restarted by a code reload never starts a second process beside the one still running", async () => {
    children("answers-slowly", "records");
    const [first, second] = [claimed("a"), claimed("b")];
    queue = [first];
    const before = await ensure();
    before?.wake();
    expect(await until(() => world.started.length === 1)).toBe(true);
    expect(world.started[0].exitedAt).toBeNull();

    // New code: the old loop takes no more rows and a new one takes the
    // queue, while the first row's process is still at work (a reload does
    // not kill a cut-out).
    vi.resetModules();
    queue = [second];
    const after = await ensure();
    expect(after).not.toBe(before);
    after?.wake();
    expect(await until(() => closed() === 2)).toBe(true);

    expect(repository.failCutout).not.toHaveBeenCalled();
    expect(
      repository.completeCutout.mock.calls.map((call) => call[0]).sort(),
    ).toEqual([first.id, second.id].sort());
    expect(world.started).toHaveLength(2);
    const [one, two] = world.started;
    expect(one.exitedAt).not.toBeNull();
    expect(two.startedAt).toBeGreaterThanOrEqual(one.exitedAt ?? Infinity);
  }, 10_000);
});
