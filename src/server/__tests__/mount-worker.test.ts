import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { MakerRef } from "@/server/maker-repository";
import type { MountOutcome } from "@/server/mount-repository";
import type { ClaimedMount } from "@/server/mount-task-repository";
import type { MountLoop, MountLoopDeps } from "@/server/mount-worker";

// The loop that lays photos on the settings that wait for it, on fakes: no
// database, no storage and no pixels. Time is the test's own; the places a
// mount takes (mount-guards) are the real ones. ensureMountWorker's own cases
// (at the end) run the real loop over a repository that is a record of calls.
const world = vi.hoisted(() => ({ database: true, cutouts: "fake" }));
const repository = vi.hoisted(() => ({
  claimMount: vi.fn(async (..._asked: unknown[]): Promise<unknown> => null),
  renewMountLease: vi.fn(async () => true),
  giveBackMount: vi.fn(async () => true),
  failMount: vi.fn(async () => "failed"),
  skipMount: vi.fn(async () => true),
  requeueExpiredMounts: vi.fn(async (..._asked: unknown[]) => 0),
  closeMount: vi.fn(async () => true),
  queueMount: vi.fn(async () => {}),
  holdProject: vi.fn(async () => true),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  hasDatabase: () => world.database,
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => world.cutouts,
  currentSegmenterId: () => (world.cutouts === "off" ? null : "fake"),
}));
vi.mock("@/server/mount-task-repository", () => repository);

const MOUNTED: MountOutcome = {
  kind: "mounted",
  outputUrl: "https://storage.test/mounts/take.png",
};

const waiting = (id: string, makerId = `studio-of-${id}`): ClaimedMount => ({
  id,
  leaseToken: "",
  attempt: 0,
  makerId,
  projectId: `project-${id}`,
  cardId: "etsy.hero",
  settingJobId: `setting-${id}`,
});
// The row as its first or a later claim hands it over.
const taken = (row: ClaimedMount, attempt = 1): ClaimedMount => ({
  ...row,
  attempt,
  leaseToken: `t-${row.id}-${attempt}`,
});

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

type Asked = { signal?: AbortSignal };

// Fresh fakes for every loop, over the rows given: a claim takes the oldest
// whose studio is not passed over, a failed one goes back once, one given
// back keeps its place and its try.
async function deps(rows: ClaimedMount[], over: Record<string, unknown> = {}) {
  const guards = await import("@/server/mount-guards");
  const running = new Map<string, ClaimedMount>();
  const fakes = {
    mode: "live" as const,
    leaseSec: 120,
    renewMs: 30_000,
    sweepMs: 20_000,
    timeoutMs: 120_000,
    claimMount: vi.fn(
      async (
        _mode: string,
        _leaseSec: number,
        except: string[],
      ): Promise<ClaimedMount | null> => {
        const at = rows.findIndex((row) => !except.includes(row.makerId));
        if (at < 0) return null;
        const [row] = rows.splice(at, 1);
        const claimed = taken(row, row.attempt + 1);
        running.set(row.id, claimed);
        return claimed;
      },
    ),
    renewMountLease: vi.fn(
      async (_id: string, _token: string, _leaseSec: number) => true,
    ),
    giveBackMount: vi.fn(async (id: string, _token: string) => {
      const row = running.get(id);
      if (row) rows.unshift({ ...row, attempt: row.attempt - 1 });
      return true;
    }),
    failMount: vi.fn(
      async (
        id: string,
        _token: string,
        _code: string,
      ): Promise<"queued" | "failed" | null> => {
        const row = running.get(id);
        if (!row || row.attempt >= 2) return "failed";
        rows.unshift(row);
        return "queued";
      },
    ),
    requeueExpiredMounts: vi.fn(async (_mode: string) => 0),
    mountWaitingSetting: vi.fn(
      async (
        _maker: MakerRef,
        _task: ClaimedMount,
        _options?: Asked,
      ): Promise<MountOutcome> => MOUNTED,
    ),
    takeMountGuard: guards.takeMountGuard,
    mountingMakers: guards.mountingMakers,
    serverFull: guards.serverFull,
    log: vi.fn((_message: string, _error?: unknown) => {}),
  } satisfies MountLoopDeps;
  return { ...fakes, ...over } as typeof fakes;
}

let loops: MountLoop[] = [];
let places: (() => void)[] = [];
const start = async (d: MountLoopDeps): Promise<MountLoop> => {
  const { createMountLoop } = await import("@/server/mount-worker");
  const loop = createMountLoop(d);
  loops.push(loop);
  return loop;
};
// Someone mounts by hand: the studio's place, held until let go.
const byHand = async (makerId: string): Promise<() => void> => {
  const { takeMountGuard } = await import("@/server/mount-guards");
  const release = takeMountGuard(makerId);
  if (typeof release !== "function") throw new Error(`no place: ${release}`);
  places.push(release);
  return release;
};

const settle = () => vi.advanceTimersByTimeAsync(0);
type Laid = [maker: MakerRef, task: ClaimedMount, options?: Asked];
const laid = (d: Awaited<ReturnType<typeof deps>>): Laid[] =>
  d.mountWaitingSetting.mock.calls;
const ids = (d: Awaited<ReturnType<typeof deps>>) =>
  laid(d).map((call) => call[1].id);

// The loop's modules take seconds to load the first time on a busy machine:
// here, with a limit of its own, and not in the first case.
beforeAll(async () => {
  await import("@/server/mount-worker");
}, 30_000);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  for (const loop of loops) loop.stop();
  loops = [];
  for (const release of places) release();
  places = [];
  await settle();
  vi.useRealTimers();
});

describe("the loop that mounts the settings that wait", () => {
  it("it mounts one at a time, whatever waits, and asks for one under a lease of two minutes", async () => {
    let running = 0;
    let peak = 0;
    const works = [held<MountOutcome>(), held<MountOutcome>()];
    const d = await deps(
      ["a", "b", "c"].map((id) => waiting(id)),
      {
        mountWaitingSetting: vi.fn(async (_maker, task: ClaimedMount) => {
          running++;
          peak = Math.max(peak, running);
          const work = works["ab".indexOf(task.id)];
          const made = work ? await work.promise : MOUNTED;
          running--;
          return made;
        }),
      },
    );
    const loop = await start(d);
    loop.wake();
    loop.wake();
    await settle();
    expect(ids(d)).toEqual(["a"]);
    loop.wake();
    await settle();
    expect(ids(d)).toEqual(["a"]);
    // The next one starts as one ends, with no sweep to wait for.
    works[0].resolve(MOUNTED);
    await settle();
    expect(ids(d)).toEqual(["a", "b"]);
    works[1].resolve(MOUNTED);
    await loop.idle();
    expect(ids(d)).toEqual(["a", "b", "c"]);
    expect(peak).toBe(1);
    for (const [mode, leaseSec] of d.claimMount.mock.calls) {
      expect([mode, leaseSec]).toEqual(["live", 120]);
    }
  });

  it("each row is mounted as its own studio, with the claimed row and a way to be told to stop; however it ends, the loop writes nothing more", async () => {
    const ends: MountOutcome[] = [
      MOUNTED,
      { kind: "skipped", code: "newer" },
      { kind: "lost" },
    ];
    const rows = ["a", "b", "c"].map((id) => waiting(id));
    const d = await deps([...rows], {
      mountWaitingSetting: vi.fn(
        async (_maker, task: ClaimedMount) => ends["abc".indexOf(task.id)],
      ),
    });
    const loop = await start(d);
    loop.wake();
    await loop.idle();

    expect(laid(d).map((c) => c.slice(0, 2))).toEqual(
      rows.map((row) => [{ id: row.makerId }, taken(row)]),
    );
    for (const [, , options] of laid(d)) {
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      expect(options?.signal?.aborted).toBe(false);
    }
    expect(d.failMount).not.toHaveBeenCalled();
    expect(d.giveBackMount).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });

  it("a wake during a pass is not lost", async () => {
    const rows: ClaimedMount[] = [];
    const looking = held<ClaimedMount | null>();
    const d = await deps(rows);
    d.claimMount.mockImplementationOnce(() => looking.promise);
    const loop = await start(d);
    loop.wake();
    await settle();
    expect(d.claimMount).toHaveBeenCalledOnce();
    // A setting lands while the loop is finding nothing.
    rows.push(waiting("late"));
    loop.wake();
    looking.resolve(null);
    await settle();
    expect(ids(d)).toEqual(["late"]);
  });

  it("the lease is renewed while it mounts, and let go once it has landed", async () => {
    const work = held<MountOutcome>();
    const d = await deps([waiting("a")], {
      mountWaitingSetting: vi.fn(() => work.promise),
    });
    const loop = await start(d);
    loop.wake();
    await settle();
    expect(d.renewMountLease).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(d.renewMountLease.mock.calls).toEqual([["a", "t-a-1", 120]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.renewMountLease).toHaveBeenCalledTimes(3);
    work.resolve(MOUNTED);
    await settle();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(d.renewMountLease).toHaveBeenCalledTimes(3);
  });

  it("when the lease is lost the mount is told to stop and nothing is written for the row", async () => {
    const work = held<MountOutcome>();
    const signals: (AbortSignal | undefined)[] = [];
    const d = await deps([waiting("a"), waiting("b")], {
      renewMountLease: vi.fn(async (id: string) => id !== "a"),
      mountWaitingSetting: vi.fn(
        async (_maker, task: ClaimedMount, options?: Asked) => {
          signals.push(options?.signal);
          return task.id === "a" ? work.promise : MOUNTED;
        },
      ),
    });
    const loop = await start(d);
    loop.wake();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(signals[0]?.aborted).toBe(true);
    // It stops between two pieces: until then its place is kept.
    expect(ids(d)).toEqual(["a"]);
    work.reject(new Error("told to stop"));
    await settle();
    expect(ids(d)).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(d.failMount).not.toHaveBeenCalled();
    expect(d.giveBackMount).not.toHaveBeenCalled();
    // It asks no more for a lease it does not hold.
    expect(
      d.renewMountLease.mock.calls.filter(
        ([id]: [string, string, number]) => id === "a",
      ),
    ).toHaveLength(1);
  });

  it("a mount that fails is tried once more by itself, then has failed, and the next row is taken", async () => {
    const refused = new Error("AccessDenied: the bucket said no to key 9f3a");
    const d = await deps([waiting("a"), waiting("b")], {
      mountWaitingSetting: vi.fn(async (_maker, task: ClaimedMount) => {
        if (task.id === "a") throw refused;
        return MOUNTED;
      }),
    });
    const loop = await start(d);
    loop.wake();
    await loop.idle();
    expect(ids(d)).toEqual(["a", "a", "b"]);
    expect(d.failMount.mock.calls).toEqual([
      ["a", "t-a-1", "other"],
      ["a", "t-a-2", "other"],
    ]);
    // The row keeps a code; what went wrong goes to the log only.
    expect(d.log.mock.calls.map(([, error]: unknown[]) => error)).toEqual([
      refused,
      refused,
    ]);
  });

  it("past two minutes the row is closed as took too long, and the loop's place and the studio's are kept until the work lets go", async () => {
    const { mountingMakers } = await import("@/server/mount-guards");
    const work = held<MountOutcome>();
    const signals: (AbortSignal | undefined)[] = [];
    const d = await deps([{ ...waiting("a"), attempt: 1 }, waiting("b")], {
      mountWaitingSetting: vi.fn(
        async (_maker, task: ClaimedMount, options?: Asked) => {
          signals.push(options?.signal);
          return task.id === "a" ? work.promise : MOUNTED;
        },
      ),
    });
    const loop = await start(d);
    loop.wake();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(d.failMount).not.toHaveBeenCalled();
    expect(signals[0]?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(d.failMount.mock.calls).toEqual([["a", "t-a-2", "timeout"]]);
    expect(signals[0]?.aborted).toBe(true);

    // The piece in hand goes on: nothing starts beside it, sweeps included.
    const renewals = d.renewMountLease.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    loop.wake();
    await settle();
    expect(ids(d)).toEqual(["a"]);
    expect(mountingMakers()).toEqual(["studio-of-a"]);
    expect(d.renewMountLease).toHaveBeenCalledTimes(renewals);

    // What it makes in the end changes nothing.
    work.resolve({ kind: "lost" });
    await settle();
    expect(ids(d)).toEqual(["a", "b"]);
    expect(d.failMount).toHaveBeenCalledOnce();
  });

  it("stopped, it gives the row it holds back at once, tells the mount to stop and takes no more", async () => {
    const work = held<MountOutcome>();
    const signals: (AbortSignal | undefined)[] = [];
    const rows = [waiting("a"), waiting("b")];
    const d = await deps(rows, {
      mountWaitingSetting: vi.fn((_maker, _task, options?: Asked) => {
        signals.push(options?.signal);
        return work.promise;
      }),
    });
    const loop = await start(d);
    loop.wake();
    await settle();
    expect(ids(d)).toEqual(["a"]);

    loop.stop();
    await settle();
    // The server may be gone before the piece in hand is done.
    expect(d.giveBackMount.mock.calls).toEqual([["a", "t-a-1"]]);
    expect(signals[0]?.aborted).toBe(true);
    // Its place in the queue and its try are the ones it had.
    expect(rows.map((row) => [row.id, row.attempt])).toEqual([
      ["a", 0],
      ["b", 0],
    ]);

    work.reject(new Error("told to stop"));
    await loop.idle();
    loop.wake();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(ids(d)).toEqual(["a"]);
    expect(d.failMount).not.toHaveBeenCalled();
    expect(d.giveBackMount).toHaveBeenCalledOnce();
  });

  it("a stopped loop claims nothing more, and gives nothing back when it held nothing", async () => {
    const d = await deps([waiting("a")]);
    const loop = await start(d);
    loop.stop();
    loop.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.claimMount).not.toHaveBeenCalled();
    expect(d.requeueExpiredMounts).not.toHaveBeenCalled();
    expect(d.giveBackMount).not.toHaveBeenCalled();
  });

  it("it holds the studio's place while it mounts and lets it go however the mount ends", async () => {
    const { mountingMakers, takeMountGuard } = await import(
      "@/server/mount-guards"
    );
    const during: unknown[] = [];
    const ends = [
      () => MOUNTED,
      () => ({ kind: "skipped", code: "dial" }),
      () => ({ kind: "lost" }),
      () => {
        throw new Error("storage down");
      },
    ];
    for (const end of ends) {
      const d = await deps([{ ...waiting("a"), attempt: 1 }], {
        mountWaitingSetting: vi.fn(async (_maker, task: ClaimedMount) => {
          during.push(takeMountGuard(task.makerId));
          return end();
        }),
      });
      const loop = await start(d);
      loop.wake();
      await loop.idle();
      expect(mountingMakers()).toEqual([]);
    }
    // Someone who clicked meanwhile was told the studio is mounting.
    expect(during).toEqual(["studio", "studio", "studio", "studio"]);
  });

  it("a studio that is mounting by hand is passed over, and another's row goes on", async () => {
    const release = await byHand("studio-one");
    const d = await deps([waiting("a", "studio-one"), waiting("b")]);
    const loop = await start(d);
    loop.wake();
    await loop.idle();
    expect(ids(d)).toEqual(["b"]);
    expect(d.claimMount.mock.calls[0][2]).toEqual(["studio-one"]);
    expect(d.giveBackMount).not.toHaveBeenCalled();
    release();
    loop.wake();
    await loop.idle();
    expect(ids(d)).toEqual(["b", "a"]);
  });

  it("with both of the server's places taken by hand it claims nothing", async () => {
    await byHand("studio-one");
    const release = await byHand("studio-two");
    const d = await deps([waiting("a")]);
    const loop = await start(d);
    loop.wake();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(d.claimMount).not.toHaveBeenCalled();
    release();
    loop.wake();
    await loop.idle();
    expect(ids(d)).toEqual(["a"]);
  });

  it("a place taken by hand between the claim and the mount gives the row back, and it is mounted once the place is free", async () => {
    let release = () => {};
    const rows = [waiting("a", "studio-one")];
    const d = await deps(rows);
    const claim = d.claimMount.getMockImplementation();
    d.claimMount.mockImplementationOnce(
      async (...asked: [string, number, string[]]) => {
        const row = (await claim?.(...asked)) ?? null;
        release = await byHand("studio-one");
        return row;
      },
    );
    const loop = await start(d);
    loop.wake();
    await loop.idle();
    expect(d.giveBackMount.mock.calls).toEqual([["a", "t-a-1"]]);
    expect(d.mountWaitingSetting).not.toHaveBeenCalled();
    expect(d.failMount).not.toHaveBeenCalled();
    expect(rows.map((row) => row.attempt)).toEqual([0]);

    release();
    loop.wake();
    await loop.idle();
    expect(laid(d).map((call) => call[1])).toEqual([
      taken(waiting("a", "studio-one")),
    ]);
  });

  it("the sweep puts expired leases back every 20 seconds, and what it put back is taken without a wake", async () => {
    const rows: ClaimedMount[] = [];
    const d = await deps(rows);
    await start(d);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(d.requeueExpiredMounts).not.toHaveBeenCalled();
    rows.push({ ...waiting("back"), attempt: 1 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(d.requeueExpiredMounts.mock.calls).toEqual([["live"]]);
    expect(ids(d)).toEqual(["back"]);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(d.requeueExpiredMounts).toHaveBeenCalledTimes(3);
  });

  it("a claim or a sweep that fails is logged and tried again on the next sweep", async () => {
    const d = await deps([waiting("a")]);
    d.claimMount.mockImplementationOnce(async () => {
      throw new Error("the database blinked");
    });
    d.requeueExpiredMounts.mockImplementationOnce(async () => {
      throw new Error('relation "MountTask" does not exist');
    });
    const loop = await start(d);
    loop.wake();
    await settle();
    expect(d.mountWaitingSetting).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(41_000);
    expect(d.log.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(ids(d)).toEqual(["a"]);
  });
});

describe("ensureMountWorker", () => {
  const globals = globalThis as Record<string, unknown>;
  let before = new Set<string>();
  let made: (MountLoop | null)[] = [];

  beforeEach(() => {
    before = new Set(Object.keys(globals));
    world.database = true;
    world.cutouts = "fake";
    for (const fake of Object.values(repository)) fake.mockClear();
  });
  afterEach(async () => {
    for (const loop of made) loop?.stop();
    made = [];
    await settle();
    // The loop is one per process: each case starts with none.
    for (const key of Object.keys(globals)) {
      if (/^kiln/.test(key) && !before.has(key)) delete globals[key];
    }
    vi.resetModules();
  });

  const ensure = async (): Promise<MountLoop | null> => {
    const { ensureMountWorker } = await import("@/server/mount-worker");
    const loop = ensureMountWorker();
    made.push(loop);
    return loop;
  };

  it("without a database there is no loop", async () => {
    world.database = false;
    expect(await ensure()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repository.claimMount).not.toHaveBeenCalled();
    expect(repository.requeueExpiredMounts).not.toHaveBeenCalled();
  });

  it("it claims and sweeps for the mode this Kiln runs in, every 20 seconds, with cut-outs off too", async () => {
    world.cutouts = "off";
    const { providerMode } = await import("@/providers/mode");
    const loop = await ensure();
    expect(loop).not.toBeNull();
    expect(await ensure()).toBe(loop);
    // It looks at once: a row may be left from before the server started.
    await settle();
    expect(repository.claimMount.mock.calls.length).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(20_500);
    expect(repository.requeueExpiredMounts.mock.calls).toEqual([
      [providerMode()],
    ]);
    for (const asked of repository.claimMount.mock.calls) {
      expect(asked).toEqual([providerMode(), 120, []]);
    }
  });

  it("a change of code restarts the loop, and one loop sweeps, not two", async () => {
    const first = await ensure();
    expect(first).not.toBeNull();
    vi.resetModules();
    const next = await ensure();
    expect(next).not.toBeNull();
    expect(next).not.toBe(first);
    expect(await ensure()).toBe(next);
    await settle();
    repository.requeueExpiredMounts.mockClear();
    await vi.advanceTimersByTimeAsync(20_500);
    expect(repository.requeueExpiredMounts).toHaveBeenCalledOnce();
  });

  it("the loop's module reaches no provider and nothing of the paid queue", async () => {
    const { existsSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const path = join(process.cwd(), "src/server/mount-worker.ts");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).not.toMatch(
      /@\/providers\/registry|@\/server\/generation-|markCallStarted|providerKey\(|providerReach|withKey\(/,
    );
  });
});
