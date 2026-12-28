import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Segmenter } from "@/server/cutout/segmenter";
import type { ClaimedCutout } from "@/server/cutout-repository";
import type { MountOutcome } from "@/server/mount-repository";
import type { ClaimedMount } from "@/server/mount-task-repository";

// A cut-out and a mount Kiln makes by itself take turns: together they would
// hold more memory than Kiln asks for. Both real loops, joined as the server
// joins them, over queues in memory, with a stand-in cut-out and a stand-in
// mount the test holds and lets go. No case waits for real time.
const board = vi.hoisted(() => ({
  reads: 0,
  gate: null as Promise<null> | null,
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  assertDatabaseUrl: () => {},
}));
vi.mock("@/server/project-repository", async (original) => ({
  ...(await original<typeof import("@/server/project-repository")>()),
  loadProjectBoard: async () => {
    board.reads++;
    return board.gate;
  },
}));

const PNG: Uint8Array = new Uint8Array([137, 80, 78, 71]);
const MADE = { png: PNG, width: 300, height: 200 };
const MOUNTED: MountOutcome = {
  kind: "mounted",
  outputUrl: "https://storage.test/mounts/take.png",
};
type Cut = typeof MADE;

// A promise the test settles when it likes.
function held<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const cutoutRow = (id: string): ClaimedCutout => ({
  id,
  leaseToken: `t-${id}`,
  attempt: 1,
  makerId: `studio-of-${id}`,
  productId: `product-${id}`,
  photoUrl: `https://storage.test/products/${id}.png`,
});
const mountRow = (id: string): ClaimedMount => ({
  id,
  leaseToken: `t-${id}`,
  attempt: 0,
  makerId: `studio-of-${id}`,
  projectId: `project-${id}`,
  cardId: "etsy.hero",
  settingJobId: `setting-${id}`,
});

const settle = () => vi.advanceTimersByTimeAsync(0);

const ending: (() => void | Promise<void>)[] = [];

// This server's two loops over the rows given. `log` is what started and
// ended, in order; each piece of work stays running until it is let go.
async function server(
  rows: { cutouts?: string[]; mounts?: string[] } = {},
  options: { mountLoop?: boolean; joined?: boolean } = {},
) {
  const turns = await import("@/server/local-turns");
  const guards = await import("@/server/mount-guards");
  const { createCutoutLoop } = await import("@/server/cutout-worker");
  const { createMountLoop } = await import("@/server/mount-worker");
  const { CutoutFailure } = await import("@/server/cutout/segmenter");
  const { CutoutCancelled } = await import("@/server/cutout/child-runner");

  const log: string[] = [];
  let running = 0;
  let peak = 0;
  const works = new Map<
    string,
    {
      signal?: AbortSignal;
      resolve(value: never): void;
      reject(error: unknown): void;
    }
  >();
  // One piece of memory-heavy work, noted as it starts and as it ends.
  function work<T>(name: string, signal?: AbortSignal): Promise<T> {
    const one = held<T>();
    works.set(name, {
      signal,
      resolve: one.resolve as (value: never) => void,
      reject: one.reject,
    });
    log.push(name);
    running++;
    peak = Math.max(peak, running);
    return one.promise.finally(() => {
      running--;
    });
  }
  const at = (name: string) => {
    const one = works.get(name);
    if (!one) throw new Error(`${name} has not started: ${log.join(", ")}`);
    return one;
  };

  const waitingCutouts = (rows.cutouts ?? []).map(cutoutRow);
  const waitingMounts = (rows.mounts ?? []).map(mountRow);
  const picking = { model: null as Promise<void> | null };
  const segmenter: Segmenter = {
    id: "test-turns",
    segment: async () => new Uint8Array(0),
  };
  const cutout = {
    segmenter: "test-turns",
    leaseSec: 120,
    renewMs: 30_000,
    sweepMs: 20_000,
    timeoutMs: 120_000,
    claimCutouts: vi.fn(async (_segmenter: string, limit: number) =>
      waitingCutouts.splice(0, limit),
    ),
    renewCutoutLease: vi.fn(async (_id: string) => true),
    completeCutout: vi.fn(async (_id: string) => true),
    failCutout: vi.fn(
      async (_id: string, _token: string, _code: string) => true,
    ),
    requeueExpiredCutouts: vi.fn(async () => 0),
    fetchAsset: vi.fn(async (url: string) => ({ bytes: Buffer.from(url) })),
    storeAsset: vi.fn(async () => "https://storage.test/masks/mask.png"),
    pickSegmenter: vi.fn(async () => {
      await picking.model;
      return segmenter;
    }),
    cutOutPhoto: vi.fn(
      (
        bytes: Uint8Array,
        _segmenter: Segmenter,
        asked?: { signal?: AbortSignal },
      ) => {
        const id = Buffer.from(bytes).toString().split("/").at(-1);
        return work<Cut>(`cut ${id?.replace(".png", "")}`, asked?.signal);
      },
    ),
    log: vi.fn((_message: string, _error?: unknown) => {}),
    turn: turns.cutoutTurn,
  };
  const mounts = new Map<string, ClaimedMount>();
  const mount = {
    mode: "live" as const,
    leaseSec: 120,
    renewMs: 30_000,
    sweepMs: 20_000,
    timeoutMs: 120_000,
    claimMount: vi.fn(
      async (_mode: string, _leaseSec: number, except: string[]) => {
        const i = waitingMounts.findIndex((r) => !except.includes(r.makerId));
        if (i < 0) return null;
        const [row] = waitingMounts.splice(i, 1);
        const claimed = { ...row, attempt: row.attempt + 1 };
        mounts.set(row.id, claimed);
        return claimed;
      },
    ),
    renewMountLease: vi.fn(async (_id: string) => true),
    giveBackMount: vi.fn(async (_id: string, _token: string) => true),
    failMount: vi.fn(
      async (
        id: string,
        _token: string,
        _code: string,
      ): Promise<"queued" | "failed" | null> => {
        const row = mounts.get(id);
        if (!row || row.attempt >= 2) return "failed";
        waitingMounts.unshift(row);
        return "queued";
      },
    ),
    requeueExpiredMounts: vi.fn(async () => 0),
    mountWaitingSetting: vi.fn(
      (
        _maker: { id: string },
        task: ClaimedMount,
        asked?: { signal?: AbortSignal },
      ) => work<MountOutcome>(`mount ${task.id}`, asked?.signal),
    ),
    takeMountGuard: guards.takeMountGuard,
    mountingMakers: guards.mountingMakers,
    serverFull: guards.serverFull,
    log: vi.fn((_message: string, _error?: unknown) => {}),
    turn: turns.mountTurn,
  };

  const cutouts = createCutoutLoop(cutout);
  const loop = options.mountLoop === false ? null : createMountLoop(mount);
  if (loop && options.joined !== false) {
    // As ensureMountWorker joins them.
    turns.onMountAsked(() => loop.wake());
    turns.onCutoutDone(() => loop.wake());
  }
  ending.push(async () => {
    cutouts.stop();
    loop?.stop();
    for (const one of works.values()) one.reject(new Error("the test ended"));
    await settle();
  });
  return {
    turns,
    guards,
    cutout,
    mount,
    cutouts,
    mountLoop: loop,
    log,
    peak: () => peak,
    signal: (name: string) => at(name).signal,
    end: async (name: string, value: Cut | MountOutcome) => {
      at(name).resolve(value as never);
      await settle();
    },
    fail: async (name: string, error: unknown) => {
      at(name).reject(error);
      await settle();
    },
    // Rows that join later, with the wake that comes with them.
    addCutout: async (id: string) => {
      waitingCutouts.push(cutoutRow(id));
      cutouts.wake();
      await settle();
    },
    addMount: async (id: string) => {
      waitingMounts.push(mountRow(id));
      loop?.wake();
      await settle();
    },
    // The model's first fetch, held.
    fetchModel: () => {
      const model = held<void>();
      picking.model = model.promise;
      return () => {
        picking.model = null;
        model.resolve();
      };
    },
    waitingMounts,
    CutoutFailure,
    CutoutCancelled,
  };
}

const globals = globalThis as Record<string, unknown>;
let before = new Set<string>();

// The loops' modules take seconds to load the first time on a busy machine:
// here, with a limit of its own, and not in the first case. Each case still
// evaluates its own copy.
beforeAll(async () => {
  await import("@/server/cutout-worker");
  await import("@/server/mount-worker");
  vi.resetModules();
}, 30_000);

beforeEach(() => {
  vi.useFakeTimers();
  before = new Set(Object.keys(globals));
  board.reads = 0;
  board.gate = null;
});
afterEach(async () => {
  for (const end of ending.splice(0).reverse()) await end();
  // The turns are one per process: each case starts with none taken.
  for (const key of Object.keys(globals)) {
    if (/^kiln/.test(key) && !before.has(key)) delete globals[key];
  }
  vi.useRealTimers();
  vi.resetModules();
});

describe("a cut-out and a mount take turns", () => {
  it("while a cut-out runs a mount is not claimed, however long it takes, and it starts as the cut-out lets go", async () => {
    const s = await server();
    await s.addCutout("a");
    expect(s.log).toEqual(["cut a"]);
    s.mount.claimMount.mockClear();

    await s.addMount("m");
    // Four sweeps pass.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(s.mount.requeueExpiredMounts.mock.calls.length).toBeGreaterThan(3);
    expect(s.mount.claimMount).not.toHaveBeenCalled();
    expect(s.waitingMounts).toEqual([mountRow("m")]);

    // No timer moves from here.
    await s.end("cut a", MADE);
    expect(s.log).toEqual(["cut a", "mount m"]);
    expect(s.peak()).toBe(1);
  });

  it("while a mount runs a cut-out waits at its own door: its lease is renewed, its limit has not started and it has not failed", async () => {
    const s = await server();
    await s.addMount("m");
    await s.addCutout("a");
    expect(s.log).toEqual(["mount m"]);
    expect(s.cutout.pickSegmenter).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(100_000);
    expect(s.cutout.cutOutPhoto).not.toHaveBeenCalled();
    expect(s.cutout.renewCutoutLease).toHaveBeenCalledTimes(3);

    await s.end("mount m", MOUNTED);
    expect(s.log).toEqual(["mount m", "cut a"]);
    // Two minutes from the claim have gone; from its start, not yet.
    await vi.advanceTimersByTimeAsync(119_000);
    expect(s.cutout.failCutout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.cutout.failCutout.mock.calls).toEqual([["a", "t-a", "timeout"]]);
    expect(s.peak()).toBe(1);
  });

  it("with cut-outs of three studios waiting, a mount runs second", async () => {
    const s = await server({ cutouts: ["a", "b", "c"] });
    s.cutouts.wake();
    await settle();
    await s.addMount("m");
    await s.end("cut a", MADE);
    await s.end("mount m", MOUNTED);
    await s.end("cut b", MADE);
    await s.end("cut c", MADE);
    expect(s.log).toEqual(["cut a", "mount m", "cut b", "cut c"]);
    expect(s.cutout.completeCutout.mock.calls.map((c) => c[0])).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(s.peak()).toBe(1);
  });

  it("every mount that can run goes before the next cut-out, one that joins meanwhile too", async () => {
    const s = await server({ cutouts: ["a", "b"] });
    s.cutouts.wake();
    await settle();
    await s.addMount("m");
    await s.addMount("n");
    await s.end("cut a", MADE);
    await s.addMount("o");
    await s.end("mount m", MOUNTED);
    await s.end("mount n", MOUNTED);
    await s.end("mount o", MOUNTED);
    expect(s.log).toEqual(["cut a", "mount m", "mount n", "mount o", "cut b"]);
    expect(s.peak()).toBe(1);
  });

  it("the model's first fetch holds no mount back", async () => {
    const s = await server();
    const fetched = s.fetchModel();
    await s.addCutout("a");
    expect(s.cutout.pickSegmenter).toHaveBeenCalledOnce();
    await s.addMount("m");
    expect(s.log).toEqual(["mount m"]);
    // Fetched while the mount runs: it waits for its turn then.
    fetched();
    await settle();
    expect(s.log).toEqual(["mount m"]);
    await s.end("mount m", MOUNTED);
    expect(s.log).toEqual(["mount m", "cut a"]);
  });
});

describe("a mount that cannot run holds no cut-out back", () => {
  it("its studio is mounting by hand", async () => {
    const s = await server();
    const release = s.guards.takeMountGuard("studio-of-m");
    if (typeof release !== "function") throw new Error("no place");
    ending.push(release);
    await s.addMount("m");
    await s.addCutout("a");
    expect(s.log).toEqual(["cut a"]);
    expect(s.waitingMounts).toEqual([mountRow("m")]);
  });

  it("both of the server's places are taken by hand", async () => {
    const s = await server();
    for (const studio of ["studio-1", "studio-2"]) {
      const release = s.guards.takeMountGuard(studio);
      if (typeof release !== "function") throw new Error("no place");
      ending.push(release);
    }
    await s.addMount("m");
    await s.addCutout("a");
    expect(s.log).toEqual(["cut a"]);
    expect(s.mount.claimMount).not.toHaveBeenCalled();
  });

  it("this server has no mount loop", async () => {
    const s = await server({ cutouts: ["a", "b"] }, { mountLoop: false });
    s.cutouts.wake();
    await settle();
    await s.end("cut a", MADE);
    expect(s.log).toEqual(["cut a", "cut b"]);
  });

  it("the database refuses its claim", async () => {
    const s = await server();
    const down = new Error('relation "MountTask" does not exist');
    s.mount.claimMount.mockRejectedValue(down);
    await s.addMount("m");
    await s.addCutout("a");
    expect(s.log).toEqual(["cut a"]);
    await s.end("cut a", MADE);
    await s.addCutout("b");
    expect(s.log).toEqual(["cut a", "cut b"]);
    expect(s.mount.log.mock.calls.map((call) => call[1])).toContain(down);
  });

  it("the database refuses the claim that was on its way when the cut-out asked, and every sweep", async () => {
    const s = await server();
    const down = new Error("the database is down");
    s.mount.requeueExpiredMounts.mockRejectedValue(down);
    const claiming = held<null>();
    s.mount.claimMount
      .mockRejectedValue(down)
      .mockImplementationOnce(() => claiming.promise);
    s.mountLoop?.wake();
    await settle();
    await s.addCutout("a");
    expect(s.cutout.pickSegmenter).toHaveBeenCalledOnce();
    expect(s.log).toEqual([]);
    claiming.reject(down);
    await settle();
    expect(s.log).toEqual(["cut a"]);
    // Asked for once more by the cut-out, and not over and over.
    expect(s.mount.claimMount).toHaveBeenCalledTimes(2);
  });
});

describe("the server ends while a cut-out waits for its turn", () => {
  it("it never starts, nor does one that asks after, and nothing is written", async () => {
    const s = await server();
    await s.addMount("m");
    await s.addCutout("a");
    expect(s.cutout.pickSegmenter).toHaveBeenCalledOnce();
    s.turns.refuseCutouts();
    s.mountLoop?.stop();
    await s.fail("mount m", new Error("told to stop"));
    // The loop is not stopped here, so the next one does ask.
    await s.addCutout("b");
    expect(s.cutout.pickSegmenter).toHaveBeenCalledTimes(2);
    expect(s.log).toEqual(["mount m"]);
    expect(s.cutout.cutOutPhoto).not.toHaveBeenCalled();
    expect(s.cutout.completeCutout).not.toHaveBeenCalled();
    expect(s.cutout.failCutout).not.toHaveBeenCalled();
    // Their leases are left to end.
    s.cutout.renewCutoutLease.mockClear();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(s.cutout.renewCutoutLease).not.toHaveBeenCalled();
  });

  it("the cut-out loop stopped by a reload lets the one that waits go on", async () => {
    const s = await server();
    await s.addMount("m");
    await s.addCutout("a");
    s.cutouts.stop();
    await s.end("mount m", MOUNTED);
    expect(s.log).toEqual(["mount m", "cut a"]);
    await s.end("cut a", MADE);
    expect(s.cutout.completeCutout).toHaveBeenCalledOnce();
  });
});

describe("a cut-out that ends badly lets the mount go", () => {
  it("it fails", async () => {
    const s = await server();
    await s.addCutout("a");
    await s.addMount("m");
    await s.fail("cut a", new s.CutoutFailure("photo"));
    expect(s.cutout.failCutout.mock.calls).toEqual([["a", "t-a", "photo"]]);
    expect(s.log).toEqual(["cut a", "mount m"]);
  });

  it("it takes too long: the mount starts only once its process is gone", async () => {
    const s = await server();
    await s.addCutout("a");
    await s.addMount("m");
    await vi.advanceTimersByTimeAsync(121_000);
    expect(s.cutout.failCutout.mock.calls).toEqual([["a", "t-a", "timeout"]]);
    expect(s.signal("cut a")?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.log).toEqual(["cut a"]);
    await s.fail("cut a", new s.CutoutCancelled());
    expect(s.log).toEqual(["cut a", "mount m"]);
    expect(s.peak()).toBe(1);
  });

  it("it loses its lease", async () => {
    const s = await server();
    s.cutout.renewCutoutLease.mockResolvedValue(false);
    await s.addCutout("a");
    await s.addMount("m");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(s.signal("cut a")?.aborted).toBe(true);
    expect(s.log).toEqual(["cut a"]);
    await s.fail("cut a", new s.CutoutCancelled());
    expect(s.log).toEqual(["cut a", "mount m"]);
    expect(s.cutout.failCutout).not.toHaveBeenCalled();
  });

  it("its process is killed with the server's own word", async () => {
    const s = await server();
    await s.addCutout("a");
    await s.addMount("m");
    s.cutouts.stop();
    await s.fail("cut a", new s.CutoutCancelled());
    expect(s.log).toEqual(["cut a", "mount m"]);
  });

  it("it loses its lease while it waits for its turn: it never starts, nothing is written, and the next one takes the turn", async () => {
    const s = await server();
    s.cutout.renewCutoutLease.mockImplementation(
      async (id: string) => id !== "a",
    );
    await s.addMount("m");
    await s.addCutout("a");
    await s.addCutout("b");
    await vi.advanceTimersByTimeAsync(31_000);
    await s.end("mount m", MOUNTED);
    expect(s.log).toEqual(["mount m", "cut b"]);
    expect(s.cutout.failCutout).not.toHaveBeenCalled();
    await s.end("cut b", MADE);
    // The one that gave up kept no turn.
    await s.addMount("n");
    expect(s.log).toEqual(["mount m", "cut b", "mount n"]);
  });
});

describe("a mount that ends badly lets the cut-out go", () => {
  it("it fails: its second try goes first, then the cut-out", async () => {
    const s = await server();
    await s.addMount("m");
    await s.addCutout("a");
    await s.fail("mount m", new Error("storage down"));
    expect(s.log).toEqual(["mount m", "mount m"]);
    await s.fail("mount m", new Error("storage down"));
    expect(s.log).toEqual(["mount m", "mount m", "cut a"]);
    expect(s.mount.failMount).toHaveBeenCalledTimes(2);
  });

  it("it takes too long: the cut-out starts only once the work settles", async () => {
    const s = await server();
    s.mount.failMount.mockResolvedValue("failed");
    await s.addMount("m");
    await s.addCutout("a");
    await vi.advanceTimersByTimeAsync(121_000);
    expect(s.mount.failMount.mock.calls).toEqual([["m", "t-m", "timeout"]]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.log).toEqual(["mount m"]);
    await s.fail("mount m", new Error("told to stop"));
    expect(s.log).toEqual(["mount m", "cut a"]);
    expect(s.peak()).toBe(1);
  });

  it("it loses its lease", async () => {
    const s = await server();
    s.mount.renewMountLease.mockResolvedValue(false);
    await s.addMount("m");
    await s.addCutout("a");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(s.signal("mount m")?.aborted).toBe(true);
    expect(s.log).toEqual(["mount m"]);
    await s.end("mount m", { kind: "lost" });
    expect(s.log).toEqual(["mount m", "cut a"]);
    expect(s.mount.failMount).not.toHaveBeenCalled();
  });

  it("its loop is stopped: the cut-out that waits goes on once the work settles, and so does the next", async () => {
    const s = await server();
    await s.addMount("m");
    await s.addCutout("a");
    s.mountLoop?.stop();
    await settle();
    expect(s.log).toEqual(["mount m"]);
    await s.fail("mount m", new Error("told to stop"));
    expect(s.log).toEqual(["mount m", "cut a"]);
    await s.end("cut a", MADE);
    await s.addCutout("b");
    expect(s.log).toEqual(["mount m", "cut a", "cut b"]);
  });
});

describe("the turns themselves", () => {
  const turns = () => import("@/server/local-turns");

  it("two copies of the module share the turn", async () => {
    const one = await turns();
    const asked = vi.fn();
    const done = vi.fn();
    one.onMountAsked(asked);
    one.onCutoutDone(done);
    const mounting = one.mountTurn();
    expect(mounting).not.toBeNull();
    vi.resetModules();
    const two = await turns();
    expect(two).not.toBe(one);
    expect(two.mountTurn()).toBeNull();

    // The other copy's cut-out waits, and asks the first copy's loop.
    let release: (() => void) | null = null;
    void two.cutoutTurn().then((given: () => void) => {
      release = given;
    });
    await settle();
    expect(asked).toHaveBeenCalled();
    expect(release).toBeNull();
    mounting?.("more");
    await settle();
    expect(release).toBeNull();
    one.mountTurn()?.("none");
    await settle();
    expect(release).not.toBeNull();
    expect(one.mountTurn()).toBeNull();
    expect(done).not.toHaveBeenCalled();
    (release as unknown as () => void)();
    await settle();
    expect(done).toHaveBeenCalledOnce();
    const next = one.mountTurn();
    expect(next).not.toBeNull();
    next?.("none");
  });

  it("only a look that began after the cut-out asked lets it through, and only one that found nothing", async () => {
    const { cutoutTurn, mountTurn, onMountAsked } = await turns();
    onMountAsked(() => {});
    // A look already under way when the cut-out asks: a mount may have
    // joined behind it.
    const earlier = mountTurn();
    let given = false;
    void cutoutTurn().then(() => {
      given = true;
    });
    await settle();
    earlier?.("none");
    await settle();
    expect(given).toBe(false);
    mountTurn()?.("more");
    await settle();
    expect(given).toBe(false);
    mountTurn()?.("none");
    await settle();
    expect(given).toBe(true);
  });

  it("the next cut-out asks again: one answer lets one through", async () => {
    const { cutoutTurn, mountTurn, onMountAsked } = await turns();
    onMountAsked(() => {});
    const first = cutoutTurn();
    mountTurn()?.("none");
    (await first)();
    let given = false;
    void cutoutTurn().then(() => {
      given = true;
    });
    await settle();
    expect(given).toBe(false);
    mountTurn()?.("none");
    await settle();
    expect(given).toBe(true);
  });

  it("a turn let go twice frees nothing the second time, on either side", async () => {
    const { cutoutTurn, mountTurn } = await turns();
    const cut = await cutoutTurn();
    cut();
    const mounting = mountTurn();
    expect(mounting).not.toBeNull();
    cut();
    expect(mountTurn()).toBeNull();
    mounting?.("none");
    const again = mountTurn();
    expect(again).not.toBeNull();
    mounting?.("none");
    expect(mountTurn()).toBeNull();
    again?.("none");
  });

  it("a cut-out told to stop while it waits gives its place in the line up", async () => {
    const { cutoutTurn, mountTurn } = await turns();
    const mounting = mountTurn();
    const stop = new AbortController();
    const waiting = cutoutTurn(stop.signal).then(
      () => "given",
      () => "gave up",
    );
    await settle();
    stop.abort();
    expect(await waiting).toBe("gave up");
    mounting?.("none");
    const next = mountTurn();
    expect(next).not.toBeNull();
    next?.("none");
  });
});

describe("a cut-out that waits lets four mounts go ahead of it", () => {
  it("a cut-out lets four mounts start ahead of it, then goes, with mounts left", async () => {
    const s = await server();
    await s.addMount("m0");
    // It asks while that one runs, which was there before it.
    await s.addCutout("a");
    for (const id of ["m1", "m2", "m3", "m4", "m5", "m6"]) await s.addMount(id);
    for (const id of ["m0", "m1", "m2", "m3"]) {
      await s.end(`mount ${id}`, MOUNTED);
    }
    expect(s.log).toEqual([
      "mount m0",
      "mount m1",
      "mount m2",
      "mount m3",
      "mount m4",
    ]);
    await s.end("mount m4", MOUNTED);
    expect(s.log.slice(5)).toEqual(["cut a"]);
    expect(s.waitingMounts.map((row) => row.id)).toEqual(["m5", "m6"]);
    // Then the ones left, with no cut-out to wait for.
    await s.end("cut a", MADE);
    await s.end("mount m5", MOUNTED);
    await s.end("mount m6", MOUNTED);
    expect(s.log.slice(5)).toEqual(["cut a", "mount m5", "mount m6"]);
    expect(s.peak()).toBe(1);
  });

  it("the next cut-out lets its own four go", async () => {
    const s = await server();
    await s.addMount("m0");
    await s.addCutout("a");
    for (let i = 1; i <= 10; i++) await s.addMount(`m${i}`);
    for (let i = 0; i <= 4; i++) await s.end(`mount m${i}`, MOUNTED);
    expect(s.log.slice(5)).toEqual(["cut a"]);
    // Mounts go first again; the next one asks while that first one runs.
    await s.end("cut a", MADE);
    expect(s.log.slice(5)).toEqual(["cut a", "mount m5"]);
    await s.addCutout("b");
    for (let i = 5; i <= 9; i++) await s.end(`mount m${i}`, MOUNTED);
    expect(s.log.slice(7)).toEqual([
      "mount m6",
      "mount m7",
      "mount m8",
      "mount m9",
      "cut b",
    ]);
    expect(s.waitingMounts.map((row) => row.id)).toEqual(["m10"]);
    expect(s.peak()).toBe(1);
  });

  it("a second try counts, and so does a mount that is skipped", async () => {
    const s = await server();
    await s.addMount("m0");
    await s.addCutout("a");
    for (const id of ["m1", "m2", "m3", "m4"]) await s.addMount(id);
    await s.end("mount m0", MOUNTED);
    await s.fail("mount m1", new Error("storage down"));
    await s.fail("mount m1", new Error("storage down"));
    await s.end("mount m2", { kind: "skipped", code: "dial" });
    await s.end("mount m3", MOUNTED);
    expect(s.log).toEqual([
      "mount m0",
      "mount m1",
      "mount m1",
      "mount m2",
      "mount m3",
      "cut a",
    ]);
    expect(s.waitingMounts.map((row) => row.id)).toEqual(["m4"]);
  });

  it("a row given back because its studio began to mount by hand does not count", async () => {
    const s = await server();
    // Someone clicks between the claim of these two and their mount, and is
    // done as the row goes back.
    const clicked = ["h1", "h2"];
    let release: (() => void) | null = null;
    const claim = s.mount.claimMount.getMockImplementation();
    s.mount.claimMount.mockImplementation(async (...asked) => {
      const row = (await claim?.(...asked)) ?? null;
      if (row && clicked.includes(row.id)) {
        const place = s.guards.takeMountGuard(row.makerId);
        if (typeof place !== "function") throw new Error("no place");
        release = place;
      }
      return row;
    });
    s.mount.giveBackMount.mockImplementation(async () => {
      release?.();
      return true;
    });

    await s.addMount("m0");
    await s.addCutout("a");
    for (const id of ["m1", "h1", "m2", "h2", "m3", "m4", "m5"]) {
      await s.addMount(id);
    }
    for (let i = 0; i <= 4; i++) await s.end(`mount m${i}`, MOUNTED);
    expect(s.mount.giveBackMount.mock.calls.map((call) => call[0])).toEqual(
      clicked,
    );
    expect(s.log).toEqual([
      "mount m0",
      "mount m1",
      "mount m2",
      "mount m3",
      "mount m4",
      "cut a",
    ]);
    expect(s.waitingMounts.map((row) => row.id)).toEqual(["m5"]);
  });

  it("a cut-out that asks while a mount is being claimed counts it", async () => {
    const s = await server();
    const claiming = held<void>();
    const claim = s.mount.claimMount.getMockImplementation();
    s.mount.claimMount.mockImplementationOnce(async (...asked) => {
      await claiming.promise;
      return (await claim?.(...asked)) ?? null;
    });
    await s.addMount("m1");
    await s.addCutout("a");
    expect(s.cutout.pickSegmenter).toHaveBeenCalledOnce();
    expect(s.log).toEqual([]);
    for (const id of ["m2", "m3", "m4", "m5"]) await s.addMount(id);
    claiming.resolve();
    await settle();
    for (let i = 1; i <= 4; i++) await s.end(`mount m${i}`, MOUNTED);
    expect(s.log).toEqual([
      "mount m1",
      "mount m2",
      "mount m3",
      "mount m4",
      "cut a",
    ]);
    expect(s.waitingMounts.map((row) => row.id)).toEqual(["m5"]);
  });

  it("one that stops waiting leaves its count behind", async () => {
    const s = await server();
    s.cutout.renewCutoutLease.mockImplementation(
      async (id: string) => id !== "a",
    );
    await s.addMount("m0");
    await s.addCutout("a");
    for (let i = 1; i <= 8; i++) await s.addMount(`m${i}`);
    for (let i = 0; i <= 2; i++) await s.end(`mount m${i}`, MOUNTED);
    // Three have gone ahead of it when its lease is lost; the next one asks.
    await s.addCutout("b");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(s.cutout.pickSegmenter).toHaveBeenCalledTimes(2);
    for (let i = 3; i <= 7; i++) await s.end(`mount m${i}`, MOUNTED);
    expect(s.log).toEqual([
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `mount m${i}`),
      "cut b",
    ]);
    expect(s.waitingMounts.map((row) => row.id)).toEqual(["m8"]);
  });

  it("a mount someone starts by hand meanwhile counts for nothing", async () => {
    const s = await server();
    const { mountProduct } = await import("@/server/mount-repository");
    await s.addMount("m0");
    await s.addCutout("a");
    for (let i = 1; i <= 5; i++) await s.addMount(`m${i}`);
    await s.end("mount m0", MOUNTED);
    for (let click = 1; click <= 5; click++) {
      await expect(
        mountProduct(
          { id: "studio-1" },
          "project-1",
          { destinationId: "etsy", slotKey: "hero" },
          {
            nudge: { dx: 0, dy: 0, size: 0 },
            front: "nothing",
            light: "matched",
          },
        ),
      ).rejects.toThrow("project not found");
    }
    expect(board.reads).toBe(5);
    for (let i = 1; i <= 4; i++) await s.end(`mount m${i}`, MOUNTED);
    expect(s.log).toEqual([
      ...[0, 1, 2, 3, 4].map((i) => `mount m${i}`),
      "cut a",
    ]);
  });

  // The turns alone, with a mount loop that starts one at each look and has
  // more behind it.
  async function line() {
    const one = await import("@/server/local-turns");
    one.onMountAsked(() => {});
    one.onCutoutDone(() => {});
    const given: string[] = [];
    const releases = new Map<string, () => void>();
    return {
      one,
      given,
      release: async (name: string) => {
        releases.get(name)?.();
        await settle();
      },
      ask: async (name: string) => {
        void one.cutoutTurn().then((release: () => void) => {
          given.push(name);
          releases.set(name, release);
        });
        await settle();
      },
      mount: async (turns = one) => {
        const turn = turns.mountTurn();
        if (!turn) throw new Error("a cut-out has the turn");
        turn.started();
        turn("more");
        await settle();
      },
    };
  }

  it("two that wait count apart, and the oldest goes first", async () => {
    const { one, given, release, ask, mount } = await line();
    await ask("first");
    await mount();
    await mount();
    await ask("second");
    await mount();
    expect(given).toEqual([]);
    await mount();
    expect(given).toEqual(["first"]);
    expect(one.mountTurn()).toBeNull();
    await release("first");
    await mount();
    expect(given).toEqual(["first"]);
    await mount();
    expect(given).toEqual(["first", "second"]);
  });

  it("two copies of the module share the count", async () => {
    const { one, given, ask, mount } = await line();
    await ask("waiting");
    await mount();
    await mount();
    vi.resetModules();
    const two = await import("@/server/local-turns");
    expect(two).not.toBe(one);
    await mount(two);
    expect(given).toEqual([]);
    await mount(two);
    expect(given).toEqual(["waiting"]);
  });
});

describe("a mount someone starts by hand", () => {
  const HERO = { destinationId: "etsy", slotKey: "hero" };
  const FIRST = {
    nudge: { dx: 0, dy: 0, size: 0 },
    front: "nothing" as const,
    light: "matched" as const,
  };

  it("it neither asks for the turn nor waits", async () => {
    const s = await server();
    const { mountProduct } = await import("@/server/mount-repository");
    const reading = held<null>();
    board.gate = reading.promise;

    // Beside a running cut-out it starts at once.
    await s.addCutout("a");
    const click = mountProduct({ id: "studio-1" }, "project-1", HERO, FIRST);
    click.catch(() => {});
    ending.push(() => reading.resolve(null));
    await settle();
    expect(board.reads).toBe(1);

    // And while it runs, the next cut-out does.
    await s.end("cut a", MADE);
    await s.addCutout("b");
    expect(s.log).toEqual(["cut a", "cut b"]);
    reading.resolve(null);
    await expect(click).rejects.toThrow("project not found");
  });

  it("only the two loops know of the turns", async () => {
    const { existsSync, readdirSync, readFileSync } = await import("node:fs");
    const { join, relative } = await import("node:path");
    const root = join(process.cwd(), "src");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.tsx?$/.test(path) && !path.includes("__tests__"))
      .map((path) => join(root, path));
    expect(existsSync(join(root, "server", "local-turns.ts"))).toBe(true);
    const naming = files
      .filter((path) =>
        /from ["'][^"']*local-turns["']|import\(["'][^"']*local-turns["']\)/.test(
          readFileSync(path, "utf8"),
        ),
      )
      .map((path) => relative(root, path))
      .sort();
    expect(naming).toEqual([
      join("server", "cutout-worker.ts"),
      join("server", "mount-worker.ts"),
    ]);
  });
});
