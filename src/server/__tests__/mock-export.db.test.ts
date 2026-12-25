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
  plannedProject,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// What an export says of a mock run's takes, on the throwaway Postgres (see
// isolation.db.test.ts). The zip itself is not built: deliver-delivery.test.ts
// covers it.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const run = vi.hoisted(() => ({ mode: "live", built: 0 }));
vi.mock("@/providers/mode", () => ({
  providerMode: () => run.mode,
  chatMode: () => run.mode,
}));
vi.mock("@/providers/asset-bytes", () => ({
  storeAsset: async () => "https://stub.local/deliveries/kit.zip",
  fetchAsset: async () => ({ bytes: new Uint8Array(), base64: "", mime: "" }),
}));
vi.mock("@/server/deliver/delivery", async (original) => ({
  ...(await original<typeof import("@/server/deliver/delivery")>()),
  buildDelivery: async () => {
    run.built += 1;
    return {
      zip: new Uint8Array(),
      filename: "kit.zip",
      files: [],
      delivered: [],
    };
  },
}));

describe.skipIf(!enabled)(
  "exporting a mock run's takes (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { deliverDestination, destinationDelivery } = await import(
      "@/server/deliver/deliver-destination"
    );
    const stamp = Date.now();
    const MOCK = `https://stub.local/cards/mock-${stamp}.png`;
    const LIVE = `https://stub.local/cards/live-${stamp}.png`;
    let a: Studio;
    let projectId = "";
    let mockKey = "";
    let mockLabel = "";

    beforeAll(async () => {
      a = await openStudio(`mock-export-${stamp}`);
      projectId = await plannedProject(
        a,
        await settingProduct(a, `MOCK-X-${stamp}`),
      );
      const row = await db.project.findFirstOrThrow({
        where: { id: projectId, makerId: a.makerId },
        select: { plan: true },
      });
      const plan = row.plan as {
        destinations: {
          destinationId: string;
          slots: {
            key: string;
            label: string;
            fill?: string;
            off?: boolean;
            approvedOutput?: string;
          }[];
        }[];
      };
      const scenes = (
        plan.destinations.find((d) => d.destinationId === "etsy")?.slots ?? []
      ).filter((s) => !s.off && (s.fill ?? "scene") === "scene");
      scenes[0].approvedOutput = MOCK;
      scenes[1].approvedOutput = LIVE;
      mockKey = scenes[0].key;
      mockLabel = scenes[0].label;
      await db.project.updateMany({
        where: { id: projectId, makerId: a.makerId },
        data: { plan: plan as object },
      });
      for (const [mode, key, outputUrl] of [
        ["mock", scenes[0].key, MOCK],
        ["live", scenes[1].key, LIVE],
      ]) {
        await settingJob(a, {
          mode,
          projectId,
          cardId: `etsy.${key}`,
          status: "done",
          outputUrl,
        });
      }
    });
    beforeEach(() => {
      run.mode = "live";
      run.built = 0;
    });
    afterAll(() => closeSettingStudio(a));

    it("refuses a live export with a mock nobody was shown, and names it", async () => {
      const result = await deliverDestination(a.as(a.ana), projectId, "etsy");
      expect(result).toMatchObject({
        error: expect.stringContaining(mockLabel),
        mocks: [
          {
            key: mockKey,
            label: mockLabel,
            at: { destinationId: "etsy", slotKey: mockKey },
          },
        ],
      });
      expect(run.built).toBe(0);
    });

    it("exports it once that frame was shown, and no other will do", async () => {
      const send = (seen: string[]) =>
        deliverDestination(a.as(a.ana), projectId, "etsy", seen);
      expect(await send(["another"])).toHaveProperty("error");
      expect(run.built).toBe(0);
      expect(await send([mockKey])).toHaveProperty("url");
      expect(run.built).toBe(1);
    });

    it("asks nothing on a mock run", async () => {
      run.mode = "mock";
      expect(
        await deliverDestination(a.as(a.ana), projectId, "etsy"),
      ).toHaveProperty("url");
    });

    it("credits a mock to no model, whatever run exports it", async () => {
      for (const mode of ["live", "mock"]) {
        run.mode = mode;
        const delivery = await destinationDelivery(
          a.as(a.ana),
          projectId,
          "etsy",
        );
        const source = delivery?.input.sourceOf(MOCK);
        expect(source).toMatchObject({
          mock: true,
          model: "mock",
          costMicros: 0,
        });
        expect(source).not.toHaveProperty("provider");
        expect(source).not.toHaveProperty("label");
        expect(source).not.toHaveProperty("check");
        expect(delivery?.input.sourceOf(LIVE)).not.toHaveProperty("mock");
      }
    });
  },
);
