import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The places a mount takes: one per studio and two on this server, shared by
// every copy of the module in the process (the server's start evaluates its
// own copy, apart from the one a click reaches). No database: the hand
// mount's cases stop it at its first read.
const board = vi.hoisted(() => ({
  reads: [] as string[],
  gate: null as Promise<null> | null,
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  assertDatabaseUrl: () => {},
}));
vi.mock("@/server/project-repository", async (original) => ({
  ...(await original<typeof import("@/server/project-repository")>()),
  loadProjectBoard: async (maker: { id: string }) => {
    board.reads.push(maker.id);
    return board.gate;
  },
}));

const guards = () => import("@/server/mount-guards");

const HERO = { destinationId: "etsy", slotKey: "hero" };
const FIRST = {
  nudge: { dx: 0, dy: 0, size: 0 },
  front: "nothing" as const,
  light: "matched" as const,
};

let taken: (() => void)[] = [];
// A place that must be free: its release, given back after the test too.
async function take(makerId: string): Promise<() => void> {
  const release = (await guards()).takeMountGuard(makerId);
  if (typeof release !== "function") {
    throw new Error(`no place for ${makerId}: ${release}`);
  }
  taken.push(release);
  return release;
}
const ask = async (makerId: string) => {
  const answer = (await guards()).takeMountGuard(makerId);
  if (typeof answer === "function") {
    taken.push(answer);
    return "taken";
  }
  return answer;
};

beforeEach(() => {
  board.reads = [];
  board.gate = null;
});
afterEach(() => {
  for (const release of taken) release();
  taken = [];
  vi.resetModules();
});

describe("the places a mount takes", () => {
  it("a studio mounts one at a time and this server two; another studio's goes on beside the first", async () => {
    const { mountingMakers, serverFull } = await guards();
    expect(mountingMakers()).toEqual([]);
    expect(serverFull()).toBe(false);

    const first = await take("studio-a");
    expect(await ask("studio-a")).toBe("studio");
    expect(serverFull()).toBe(false);
    await take("studio-b");
    expect([...mountingMakers()].sort()).toEqual(["studio-a", "studio-b"]);
    expect(serverFull()).toBe(true);
    expect(await ask("studio-c")).toBe("server");
    // A studio that is mounting is told so, even on a full server.
    expect(await ask("studio-a")).toBe("studio");

    first();
    expect(mountingMakers()).toEqual(["studio-b"]);
    expect(serverFull()).toBe(false);
    expect(await ask("studio-c")).toBe("taken");
  });

  it("two copies of the module share one guard", async () => {
    const one = await guards();
    const release = await take("studio-a");
    vi.resetModules();
    const two = await guards();
    expect(two).not.toBe(one);

    expect(two.mountingMakers()).toEqual(["studio-a"]);
    expect(two.takeMountGuard("studio-a")).toBe("studio");
    await take("studio-b");
    // The server's two places are counted over both copies.
    expect(one.serverFull()).toBe(true);
    expect(one.takeMountGuard("studio-c")).toBe("server");
    // Let go through the first copy, the place is free in the second.
    release();
    expect(two.mountingMakers()).toEqual(["studio-b"]);
    expect(two.serverFull()).toBe(false);
  });

  it("a guard let go twice frees one place", async () => {
    const { mountingMakers, serverFull } = await guards();
    const first = await take("studio-a");
    await take("studio-b");
    first();
    first();
    // One place came free, not two.
    await take("studio-c");
    expect(serverFull()).toBe(true);
    expect(await ask("studio-d")).toBe("server");
    // Nor does an old release free the studio's next mount.
    taken.pop()?.();
    await take("studio-a");
    first();
    expect(mountingMakers()).toContain("studio-a");
    expect(await ask("studio-a")).toBe("studio");
  });

  it("who waits is told when a place is free, once each time, whichever copy let it go", async () => {
    const { mountingMakers, onMountGuardFree } = await guards();
    const seen: string[][] = [];
    onMountGuardFree(() => {
      // By the time it is told, the place is free.
      seen.push([...mountingMakers()]);
    });
    vi.resetModules();
    const first = await take("studio-a");
    await take("studio-b");
    expect(await ask("studio-c")).toBe("server");
    expect(seen).toEqual([]);

    first();
    await vi.waitFor(() => expect(seen).toEqual([["studio-b"]]));
    first();
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toHaveLength(1);
  });
});

describe("a mount asked for by hand and the places", () => {
  it("while a studio's place is held elsewhere its click is refused in today's words, with nothing read; so is any on a full server", async () => {
    const { mountProduct, MountRefusal } = await import(
      "@/server/mount-repository"
    );
    await take("studio-a");
    const own = mountProduct({ id: "studio-a" }, "project-1", HERO, FIRST);
    await expect(own).rejects.toThrow(
      "Kiln is already mounting a product; try again in a moment.",
    );
    await expect(own).rejects.toBeInstanceOf(MountRefusal);
    await take("studio-b");
    await expect(
      mountProduct({ id: "studio-c" }, "project-1", HERO, FIRST),
    ).rejects.toThrow(
      "Kiln is busy mounting other products; try again in a moment.",
    );
    expect(board.reads).toEqual([]);
  });

  it("a click holds its studio's place until it ends, refused or not", async () => {
    const { mountingMakers } = await guards();
    let answer = (_none: null) => {};
    board.gate = new Promise<null>((resolve) => {
      answer = resolve;
    });
    const { mountProduct } = await import("@/server/mount-repository");
    const click = mountProduct({ id: "studio-a" }, "project-1", HERO, FIRST);
    click.catch(() => {});
    try {
      expect(mountingMakers()).toEqual(["studio-a"]);
      expect(await ask("studio-a")).toBe("studio");
      expect(await ask("studio-b")).toBe("taken");
    } finally {
      answer(null);
    }
    await expect(click).rejects.toThrow("project not found");
    expect(mountingMakers()).toEqual(["studio-b"]);
  });
});
