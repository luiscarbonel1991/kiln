import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeSettingStudio,
  plannedProject,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// Which of a project's takes a mock run made, on the throwaway Postgres (see
// isolation.db.test.ts): read from the job that made each, whatever run asks.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)("the takes a mock run made (database)", async () => {
  const { db } = await import("@/lib/db");
  const { openStudio } = await import(
    "@/server/__tests__/fixtures/studio-keys"
  );
  const { mockTakes, projectGenerationState } = await import(
    "@/server/generation-repository"
  );
  const stamp = Date.now();
  const url = (name: string) => `https://stub.local/cards/${name}-${stamp}.png`;
  const MOCK = url("mock");
  const LIVE = url("live");
  const ON_MOCK = url("on-mock");
  const ON_LIVE = url("on-live");
  const all = [MOCK, LIVE, ON_MOCK, ON_LIVE, url("upload")];
  let a: Studio;
  let b: Studio;
  let projectId = "";

  beforeAll(async () => {
    a = await openStudio(`mock-a-${stamp}`);
    b = await openStudio(`mock-b-${stamp}`);
    projectId = await plannedProject(
      a,
      await settingProduct(a, `MOCK-A-${stamp}`),
    );
    const done = (mode: string, cardId: string, outputUrl: string) =>
      settingJob(a, { mode, projectId, cardId, status: "done", outputUrl });
    await done("mock", "etsy.hero", MOCK);
    await done("live", "etsy.in-use", LIVE);
    for (const [mode, outputUrl] of [
      ["mock", ON_MOCK],
      ["live", ON_LIVE],
    ] as const) {
      const { jobId } = await done(
        mode,
        "setting:etsy.hero",
        url(`setting-${mode}`),
      );
      await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId,
          cardId: "etsy.hero",
          settingJobId: jobId,
          cutoutId: "c-1",
          outputUrl,
          record: {},
        },
      });
    }
    for (const [cardId, output] of [
      ["etsy.hero", MOCK],
      ["etsy.in-use", LIVE],
    ]) {
      await db.card.updateMany({
        where: { projectId, cardId },
        data: { outputs: [output], status: "done" },
      });
    }
  });

  afterAll(async () => {
    await closeSettingStudio(a);
    await closeSettingStudio(b);
  });

  it("names the mock's takes and those composed on a mock's setting, no other", async () => {
    const found = await mockTakes(a.as(a.ana), projectId, all);
    expect([...found].sort()).toEqual([MOCK, ON_MOCK].sort());
    expect(await mockTakes(a.as(a.ana), projectId, [])).toEqual([]);
  });

  it("answers another studio nothing", async () => {
    expect(await mockTakes(b.as(b.ana), projectId, all)).toEqual([]);
  });

  it("the editor's poll carries the ones its cards show", async () => {
    const state = await projectGenerationState(a.as(a.ana), projectId);
    expect(state.mocks).toEqual([MOCK]);
  });
});
