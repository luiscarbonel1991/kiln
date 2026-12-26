import { Resvg } from "@resvg/resvg-js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  closeSettingStudio,
  markerRecord,
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// Two studios on one database (the throwaway Postgres: see
// isolation.db.test.ts), each with a planned project and its frames'
// settings, written straight into the table in a mode no worker claims.
// Neither reads nor rewrites the other's; looking again is free and makes no
// job.
const MODE = "setting-isolation-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

// No provider may be reached from here.
const reached = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/providers/registry", async (original) => {
  const real = await original<typeof import("@/providers/registry")>();
  const refuse = () => {
    reached.calls++;
    throw new Error("a provider was reached");
  };
  return {
    ...real,
    getImageProvider: refuse,
    getVideoProvider: refuse,
    getVisionProvider: refuse,
  };
});

// A warm room with one magenta marker, as a PNG.
function settingPng(): Uint8Array {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#ece3d4"/><rect y="800" width="1024" height="224" fill="#b9a183"/><rect x="400" y="370" width="225" height="135" fill="#e010e0"/></svg>`;
  return new Uint8Array(new Resvg(svg).render().asPng());
}

describe.skipIf(!enabled)("two studios' settings on one database", async () => {
  const { db } = await import("@/lib/db");
  const { openStudio } = await import(
    "@/server/__tests__/fixtures/studio-keys"
  );
  const { recheckSetting, settingOf } = await import(
    "@/server/setting-repository"
  );

  let a: Studio;
  let b: Studio;
  let aProject = "";
  let bProject = "";
  const ids: Record<string, string> = {};
  const stamp = Date.now();
  const hero = { destinationId: "etsy", slotKey: "hero" };
  const inUse = { destinationId: "etsy", slotKey: "in-use" };
  const lifestyle = { destinationId: "etsy", slotKey: "lifestyle" };

  const fetchAsset = vi.fn(async (_url: string) => ({
    bytes: Buffer.from(settingPng()),
    base64: "",
    mime: "image/png",
  }));
  const storeAsset = vi.fn(
    async (_bytes: Uint8Array, _mime: string, prefix: string) =>
      `https://stub.local/${prefix}/again.png`,
  );

  beforeAll(async () => {
    a = await openStudio(`seti-a-${stamp}`);
    b = await openStudio(`seti-b-${stamp}`);
    aProject = await plannedProject(
      a,
      await settingProduct(a, `SETI-A-${stamp}`),
    );
    bProject = await plannedProject(
      b,
      await settingProduct(b, `SETI-B-${stamp}`),
    );
    const at = (minutesAgo: number) =>
      new Date(Date.now() - minutesAgo * 60_000);
    // Studio A's hero: an older setting, a newer one, then a failed try.
    ids.aOld = (
      await settingJob(a, {
        mode: MODE,
        projectId: aProject,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`a-old-${stamp}`),
        marker: markerRecord("missing"),
        finishedAt: at(30),
      })
    ).jobId;
    ids.aNew = (
      await settingJob(a, {
        mode: MODE,
        projectId: aProject,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`a-new-${stamp}`),
        marker: markerRecord("unchecked"),
        finishedAt: at(20),
      })
    ).jobId;
    await db.generationJob.update({
      where: { id: ids.aNew },
      data: {
        productHash: "hash-a",
        usage: {
          answered: "gpt-image-1.5",
          inputTextTokens: 240,
          inputImageTokens: 0,
          outputTokens: 4200,
        },
      },
    });
    await settingJob(a, {
      mode: MODE,
      projectId: aProject,
      cardId: "setting:etsy.hero",
      status: "failed",
      error: "OpenAI answered 503",
      finishedAt: at(10),
    });
    // Studio A's in-use: only a failed and a canceled setting.
    await settingJob(a, {
      mode: MODE,
      projectId: aProject,
      cardId: "setting:etsy.in-use",
      status: "failed",
      error: "OpenAI answered 503",
    });
    await settingJob(a, {
      mode: MODE,
      projectId: aProject,
      cardId: "setting:etsy.in-use",
      status: "canceled",
    });
    // Studio B's hero.
    ids.b = (
      await settingJob(b, {
        mode: MODE,
        projectId: bProject,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`b-${stamp}`),
        // Not looked at: the one kind a second look is for.
        marker: markerRecord("unchecked", `b-${stamp}`),
      })
    ).jobId;
  });

  afterAll(async () => {
    await closeSettingStudio(a);
    await closeSettingStudio(b);
  });

  beforeEach(() => {
    fetchAsset.mockClear();
    storeAsset.mockClear();
    reached.calls = 0;
  });

  const rowsOf = (studio: Studio) =>
    db.generationJob.findMany({
      where: { makerId: studio.makerId },
      orderBy: { id: "asc" },
    });

  it("each studio reads its own frame's latest finished setting; another studio's project reads null", async () => {
    expect(await settingOf(a.as(a.ana), aProject, hero)).toEqual({
      jobId: ids.aNew,
      outputUrl: SETTING_URL(`a-new-${stamp}`),
      marker: markerRecord("unchecked"),
      productHash: "hash-a",
      model: { provider: "openai", model: "gpt-image-1.5" },
    });
    // A member of the studio reads the same.
    expect((await settingOf(a.as(a.bob), aProject, hero))?.jobId).toBe(
      ids.aNew,
    );
    expect(await settingOf(b.as(b.ana), bProject, hero)).toMatchObject({
      jobId: ids.b,
      outputUrl: SETTING_URL(`b-${stamp}`),
      model: { provider: "openai", model: "gpt-image-2" },
    });
    expect(await settingOf(b.as(b.ana), aProject, hero)).toBeNull();
    expect(await settingOf(a.as(a.ana), bProject, hero)).toBeNull();
  });

  it("a frame with no finished setting reads null", async () => {
    expect(await settingOf(a.as(a.ana), aProject, inUse)).toBeNull();
    expect(await settingOf(a.as(a.ana), aProject, lifestyle)).toBeNull();
  });

  it("looking again rewrites the marker of the frame's latest finished setting, with no job and no paid call", async () => {
    const before = await rowsOf(a);
    const record = await recheckSetting(a.as(a.bob), aProject, hero, {
      fetchAsset,
      storeAsset,
    });
    expect(fetchAsset).toHaveBeenCalledWith(SETTING_URL(`a-new-${stamp}`));
    expect(record.status).toBe("found");
    expect(record.scene).toEqual({ width: 1024, height: 1024 });
    expect(record.found?.maskUrl).toBe("https://stub.local/masks/again.png");
    const after = await rowsOf(a);
    expect(after.map((j) => j.id)).toEqual(before.map((j) => j.id));
    const rewritten = after.find((j) => j.id === ids.aNew);
    expect(rewritten?.marker).toEqual(record);
    // Nothing else of the row moved, and nothing was spent.
    const was = before.find((j) => j.id === ids.aNew);
    expect(rewritten?.actualMicros).toBe(was?.actualMicros);
    expect(rewritten?.status).toBe("done");
    expect(after.find((j) => j.id === ids.aOld)?.marker).toEqual(
      markerRecord("missing"),
    );
    expect(reached.calls).toBe(0);
  });

  it("with only a failed or canceled setting, looking again is refused in the maker's words", async () => {
    const before = await rowsOf(a);
    for (const frame of [inUse, lifestyle]) {
      await expect(
        recheckSetting(a.as(a.ana), aProject, frame, {
          fetchAsset,
          storeAsset,
        }),
      ).rejects.toThrow("This frame has no setting to look at.");
    }
    expect(fetchAsset).not.toHaveBeenCalled();
    expect(await rowsOf(a)).toEqual(before);
  });

  it("a setting that cannot be fetched is refused, and its record stays as it was", async () => {
    const before = await rowsOf(b);
    const broken = vi.fn(async () => {
      throw new Error("storage down");
    });
    await expect(
      recheckSetting(b.as(b.ana), bProject, hero, {
        fetchAsset: broken,
        storeAsset,
      }),
    ).rejects.toThrow("That setting could not be fetched.");
    expect(storeAsset).not.toHaveBeenCalled();
    expect(await rowsOf(b)).toEqual(before);
  });

  it("looking again at another studio's project is not found, and writes nothing", async () => {
    const beforeA = await rowsOf(a);
    const beforeB = await rowsOf(b);
    await expect(
      recheckSetting(b.as(b.ana), aProject, hero, { fetchAsset, storeAsset }),
    ).rejects.toThrow();
    await expect(
      recheckSetting(a.as(a.bob), bProject, hero, { fetchAsset, storeAsset }),
    ).rejects.toThrow();
    expect(fetchAsset).not.toHaveBeenCalled();
    expect(storeAsset).not.toHaveBeenCalled();
    expect(await rowsOf(a)).toEqual(beforeA);
    expect(await rowsOf(b)).toEqual(beforeB);
  });

  it("a setting Kiln already looked at is not looked at again, and nothing is fetched or written", async () => {
    const found = (
      await settingJob(a, {
        mode: MODE,
        projectId: aProject,
        cardId: "setting:instagram.hook",
        status: "done",
        outputUrl: SETTING_URL(`a-hook-${stamp}`),
        marker: markerRecord("found", `a-hook-${stamp}`),
      })
    ).jobId;
    const before = await rowsOf(a);
    await expect(
      recheckSetting(
        a.as(a.ana),
        aProject,
        { destinationId: "instagram", slotKey: "hook" },
        { fetchAsset, storeAsset },
      ),
    ).rejects.toThrow(
      "Kiln has already looked at this setting; make another one if it is not right.",
    );
    expect(fetchAsset).not.toHaveBeenCalled();
    expect(storeAsset).not.toHaveBeenCalled();
    expect(await rowsOf(a)).toEqual(before);
    expect(before.find((j) => j.id === found)?.marker).toEqual(
      markerRecord("found", `a-hook-${stamp}`),
    );
  });

  it("a studio has one look at a time: a second is refused while one runs, and another studio's goes on", async () => {
    const beforeA = await rowsOf(a);
    await db.$transaction(
      async (tx) => {
        // Studio A's look holds its lock, as a running one does.
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(
            hashtextextended(${`setting-look:${a.makerId}`}, 0))`;
        await expect(
          recheckSetting(a.as(a.bob), aProject, hero, {
            fetchAsset,
            storeAsset,
          }),
        ).rejects.toThrow(
          "Kiln is already looking at a setting; try again in a moment.",
        );
        expect(fetchAsset).not.toHaveBeenCalled();
        // Studio B's own setting, not looked at, is looked at meanwhile.
        const record = await recheckSetting(b.as(b.ana), bProject, hero, {
          fetchAsset,
          storeAsset,
        });
        expect(record.status).toBe("found");
      },
      { timeout: 30_000 },
    );
    expect(await rowsOf(a)).toEqual(beforeA);
    const bRow = (await rowsOf(b)).find((j) => j.id === ids.b);
    expect((bRow?.marker as { status?: string } | null)?.status).toBe("found");
    expect(reached.calls).toBe(0);
  });

  it("a studio's quote never reads the other's project", async () => {
    const { settingQuotes } = await import("@/server/generation-queue");
    const { loadProjectBoard } = await import("@/server/project-repository");
    const { frameSettings } = await import("@/server/setting-view");
    for (const [studio, own, other] of [
      [a, aProject, bProject],
      [b, bProject, aProject],
    ] as const) {
      const me = studio.as(studio.ana);
      const theirs = await loadProjectBoard(me, other);
      expect(theirs).toBeNull();
      expect(await settingQuotes(me, theirs, [hero, lifestyle])).toEqual({});
      expect(await frameSettings(me, other)).toEqual({});
      const quotes = await settingQuotes(me, await loadProjectBoard(me, own), [
        hero,
        lifestyle,
      ]);
      expect(Object.keys(quotes).sort()).toEqual([
        "etsy.hero",
        "etsy.lifestyle",
      ]);
    }
    expect(reached.calls).toBe(0);
  });
});
