import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { MountOutcome } from "@/server/mount-repository";
import type { ClaimedMount } from "@/server/mount-task-repository";
import type { MountLoop } from "@/server/mount-worker";

// The server's own mount loop (ensureMountWorker) as it is wired: what starts
// it, what wakes it, whose keys are in reach while it runs and what happens
// when the server is told to end. The repository is a record of calls, the
// mount itself a stand-in, and time is the test's own.
const world = vi.hoisted(() => ({
  // The rows that wait; a claim passes over the studios it is told to.
  rows: [] as { id: string; makerId: string }[],
  // The provider key in reach each time a row is mounted.
  keysInReach: [] as (string | undefined)[],
  // Set to keep the mounts running.
  gate: null as Promise<unknown> | null,
  // What the paid queue's worker was built with.
  worker: [] as { completeJob(...args: unknown[]): Promise<boolean> }[],
}));
const repository = vi.hoisted(() => ({
  claimMount: vi.fn(
    async (
      _mode: string,
      _leaseSec: number,
      except: string[],
    ): Promise<unknown> => {
      const at = world.rows.findIndex((r) => !except.includes(r.makerId));
      return at < 0 ? null : world.rows.splice(at, 1)[0];
    },
  ),
  renewMountLease: vi.fn(async () => true),
  giveBackMount: vi.fn(async (_id: string, _token: string) => true),
  failMount: vi.fn(
    async (_id: string, _token: string, _code: string) => "failed",
  ),
  skipMount: vi.fn(async () => true),
  requeueExpiredMounts: vi.fn(async () => 0),
  closeMount: vi.fn(async () => true),
  queueMount: vi.fn(async () => {}),
  holdProject: vi.fn(async () => true),
}));
const completeJob = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<boolean> => true),
);
const recheckSetting = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "found" })),
);
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  hasDatabase: () => true,
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => "off",
  currentSegmenterId: () => null,
}));
vi.mock("@/server/mount-task-repository", () => repository);
vi.mock("@/server/mount-repository", async (original) => {
  const { currentProviderKeys } = await import("@/providers/keys");
  return {
    ...(await original<typeof import("@/server/mount-repository")>()),
    mountWaitingSetting: async (): Promise<MountOutcome> => {
      world.keysInReach.push(currentProviderKeys().openai);
      await world.gate;
      world.keysInReach.push(currentProviderKeys().openai);
      return { kind: "mounted", outputUrl: "https://storage.test/take.png" };
    },
  };
});
// A studio's saved keys, without a database: each studio has one of its own.
vi.mock("@/server/provider-keys", async (original) => {
  const { withProviderKeys } = await import("@/providers/keys");
  return {
    ...(await original<typeof import("@/server/provider-keys")>()),
    withMakerKeys: <T>(maker: { id: string }, work: () => Promise<T>) =>
      withProviderKeys({ openai: `key-of-${maker.id}` }, work),
  };
});
// The paid queue's worker never runs here: only what it was handed is read.
vi.mock("@/server/generation-worker", async (original) => ({
  ...(await original<typeof import("@/server/generation-worker")>()),
  createWorker: (deps: (typeof world.worker)[number]) => {
    world.worker.push(deps);
    return {
      wake: () => {},
      stop: () => {},
      active: () => 0,
      idle: async () => {},
    };
  },
}));
vi.mock("@/server/generation-repository", async (original) => ({
  ...(await original<typeof import("@/server/generation-repository")>()),
  completeJob,
}));
vi.mock("@/server/setting-repository", async (original) => ({
  ...(await original<typeof import("@/server/setting-repository")>()),
  recheckSetting,
}));
vi.mock("@/server/session", () => ({
  requireMaker: async () => ({
    id: "studio-1",
    slug: "studio-1",
    name: "Studio",
    member: { id: "member-1", userId: "user-1", role: "owner" },
  }),
  denyWithoutSession: async () => null,
}));
vi.mock("next/cache", () => ({ refresh: () => {} }));

const claimed = (id: string): ClaimedMount => ({
  id: `row-${id}`,
  leaseToken: `t-${id}`,
  attempt: 1,
  makerId: `studio-of-${id}`,
  projectId: `project-${id}`,
  cardId: "etsy.hero",
  settingJobId: `setting-${id}`,
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const claims = () => repository.claimMount.mock.calls.length;

describe("the server's mount loop", () => {
  const globals = globalThis as Record<string, unknown>;
  let before = new Set<string>();
  let listeners: unknown[] = [];
  let made: (MountLoop | null)[] = [];
  let open = () => {};

  const ensure = async (): Promise<MountLoop | null> => {
    const { ensureMountWorker } = await import("@/server/mount-worker");
    const loop = ensureMountWorker();
    made.push(loop);
    return loop;
  };
  // Mounts stay running until the case, or its end, lets them go.
  const hold = () => {
    world.gate = new Promise((resolve) => {
      open = () => resolve(undefined);
    });
  };
  const added = () =>
    process.listeners("SIGTERM").filter((l) => !listeners.includes(l));

  // The server's modules take seconds to load the first time on a busy
  // machine: here, with a limit of its own, and not in the first case. Each
  // case still evaluates its own copy.
  beforeAll(async () => {
    await import("@/instrumentation");
    await import("@/server/generation-queue");
    await import("@/server/cutout-worker");
    await import("@/server/mount-worker");
    await import("@/app/actions/frame-setting");
    vi.resetModules();
  }, 30_000);

  beforeEach(() => {
    vi.useFakeTimers();
    before = new Set(Object.keys(globals));
    listeners = process.listeners("SIGTERM");
    world.rows = [];
    world.keysInReach = [];
    world.gate = null;
    world.worker = [];
    open = () => {};
    for (const fake of Object.values(repository)) fake.mockClear();
    completeJob.mockReset().mockResolvedValue(true);
    recheckSetting.mockReset().mockResolvedValue({ status: "found" });
  });

  afterEach(async () => {
    open();
    for (const loop of made) loop?.stop();
    made = [];
    await settle();
    for (const listener of added()) {
      process.removeListener("SIGTERM", listener);
    }
    for (const key of Object.keys(globals)) {
      if (/^kiln/.test(key) && !before.has(key)) delete globals[key];
    }
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.resetModules();
  });

  it("the server's start brings it up, with cut-outs off too, and not in the edge runtime or a build", async () => {
    const { register } = await import("@/instrumentation");
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await register();
    await settle();
    expect(claims()).toBe(0);

    vi.stubEnv("NEXT_PHASE", "");
    await register();
    await settle();
    expect(claims()).toBeGreaterThan(0);
    // It is the one a later call finds.
    const loop = await ensure();
    expect(await ensure()).toBe(loop);
  });

  it("a setting that lands wakes it once it is written, and one that did not land does not", async () => {
    await ensure();
    const { ensureGenerationWorker } = await import(
      "@/server/generation-queue"
    );
    ensureGenerationWorker();
    await settle();
    expect(world.worker).toHaveLength(1);
    const worker = world.worker[0];
    const landing = ["job-1", "token-1", "https://storage.test/s.png"];
    repository.claimMount.mockClear();

    let write = (_landed: boolean) => {};
    completeJob.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          write = resolve;
        }),
    );
    const landed = worker.completeJob(...landing, null, undefined, "marker");
    await settle();
    expect(claims()).toBe(0);
    write(true);
    expect(await landed).toBe(true);
    await settle();
    expect(completeJob.mock.calls).toEqual([
      [...landing, null, undefined, "marker"],
    ]);
    const woken = claims();
    expect(woken).toBeGreaterThan(0);

    // A lease lost, or a write that failed: the worker is told as before.
    completeJob.mockResolvedValueOnce(false);
    expect(await worker.completeJob(...landing)).toBe(false);
    const down = new Error("the database went away");
    completeJob.mockRejectedValueOnce(down);
    await expect(worker.completeJob(...landing)).rejects.toBe(down);
    await settle();
    expect(claims()).toBe(woken);
  });

  it("looking again at a setting wakes it, and a look that was refused does not", async () => {
    await ensure();
    await settle();
    repository.claimMount.mockClear();
    const { lookAgainSettingAction } = await import(
      "@/app/actions/frame-setting"
    );
    const { SettingRefusal } = await import("@/server/setting-repository");
    const frame = {
      projectId: "project-1",
      destinationId: "etsy",
      slotKey: "hero",
    };
    recheckSetting.mockRejectedValueOnce(new SettingRefusal("not now"));
    expect(await lookAgainSettingAction(frame)).toEqual({ error: "not now" });
    await settle();
    expect(claims()).toBe(0);
    expect(await lookAgainSettingAction(frame)).toEqual({ ok: true });
    await settle();
    expect(claims()).toBeGreaterThan(0);
  });

  it("a place let go wakes it: a row passed over does not wait for the sweep", async () => {
    const { takeMountGuard } = await import("@/server/mount-guards");
    const release = takeMountGuard("studio-of-a");
    if (typeof release !== "function") throw new Error("no place");
    try {
      world.rows = [claimed("a")];
      await ensure();
      await settle();
      expect(world.keysInReach).toEqual([]);
    } finally {
      release();
    }
    await settle();
    expect(world.keysInReach).toHaveLength(2);
    expect(world.rows).toEqual([]);
  });

  it("a row woken from inside another studio's request never runs within that studio's keys", async () => {
    const { withProviderKeys } = await import("@/providers/keys");
    const loop = await ensure();
    await settle();
    const theirs = "key-of-the-studio-that-asked";
    world.rows = [claimed("a"), claimed("b")];
    await withProviderKeys({ openai: theirs }, async () => {
      expect(await ensure()).toBe(loop);
      loop?.wake();
    });
    await settle();
    expect(world.keysInReach).toHaveLength(4);
    const [a1, a2, b1, b2] = world.keysInReach;
    for (const key of [a1, a2]) {
      expect([undefined, "key-of-studio-of-a"]).toContain(key);
    }
    for (const key of [b1, b2]) {
      expect([undefined, "key-of-studio-of-b"]).toContain(key);
    }
  });

  it("a mock run told to fail its mounts fails them, and lands none; a live one does not listen", async () => {
    vi.stubEnv("KILN_MOCK_MOUNT", "fail");
    vi.stubEnv("KILN_PROVIDERS", "mock");
    world.rows = [claimed("a")];
    await ensure();
    await settle();
    expect(repository.claimMount.mock.calls[0][0]).toBe("mock");
    expect(repository.failMount.mock.calls).toEqual([
      ["row-a", "t-a", "other"],
    ]);
    expect(world.keysInReach).toEqual([]);

    vi.stubEnv("KILN_PROVIDERS", "live");
    vi.resetModules();
    repository.failMount.mockClear();
    world.rows = [claimed("b")];
    await ensure();
    await settle();
    expect(repository.failMount).not.toHaveBeenCalled();
    expect(world.keysInReach).toHaveLength(2);
  });

  it("a mock run takes its usual time before it mounts, the row already running; a live one does not wait", async () => {
    vi.stubEnv("KILN_MOCK_DELAY_MS", "8000");
    vi.stubEnv("KILN_PROVIDERS", "mock");
    world.rows = [claimed("a")];
    await ensure();
    await settle();
    expect(world.rows).toEqual([]);
    await vi.advanceTimersByTimeAsync(7_900);
    expect(world.keysInReach).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(world.keysInReach).toHaveLength(2);

    vi.stubEnv("KILN_PROVIDERS", "live");
    vi.resetModules();
    world.keysInReach = [];
    world.rows = [claimed("b")];
    await ensure();
    await settle();
    expect(world.keysInReach).toHaveLength(2);
  });

  it("told to end, the server gives the row it mounts back at once, whichever code started the loop, and takes no more", async () => {
    hold();
    await ensure();
    await settle();
    // Reloaded: the loop of that moment is the one that answers.
    vi.resetModules();
    const loop = await ensure();
    await settle();
    world.rows = [claimed("a"), claimed("b")];
    loop?.wake();
    await settle();
    expect(world.keysInReach).toHaveLength(1);

    const told = added();
    expect(told.length).toBeGreaterThan(0);
    for (const listener of told) {
      (listener as (signal: string) => void)("SIGTERM");
    }
    await settle();
    expect(repository.giveBackMount.mock.calls).toEqual([["row-a", "t-a"]]);
    open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.rows.map((row) => row.id)).toEqual(["row-b"]);
    expect(repository.failMount).not.toHaveBeenCalled();
  });

  it("restarting the loop on new code adds no listener for the server's end each time", async () => {
    await ensure();
    const afterFirst = process.listenerCount("SIGTERM");
    for (let reload = 0; reload < 4; reload++) {
      vi.resetModules();
      expect(await ensure()).not.toBeNull();
    }
    expect(process.listenerCount("SIGTERM")).toBe(afterFirst);
  });
});
