import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { CurrentMaker } from "@/server/maker-repository";

// What the product page and its poll are handed for a cut-out, state by
// state, on the throwaway Postgres (see project-repository.db.test.ts). The
// owner and a member of the same studio are handed the same thing in every
// state. The segmenter "this Kiln runs" is an id of this file's own, so the
// queued and running rows written here are no loop's to claim.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const world = vi.hoisted(() => ({
  mode: "fake" as "local" | "fake" | "off",
  segmenter: "",
  modelPresent: true,
}));
vi.mock("@/server/cutout/mode", async (original) => ({
  ...(await original<typeof import("@/server/cutout/mode")>()),
  cutoutMode: () => world.mode,
  currentSegmenterId: () => (world.mode === "off" ? null : world.segmenter),
}));
vi.mock("@/server/cutout/model-file", async (original) => ({
  ...(await original<typeof import("@/server/cutout/model-file")>()),
  modelPresent: () => world.modelPresent,
}));

const KEYS = [
  "maskUrl",
  "modelReady",
  "photoUrl",
  "reason",
  "segmenter",
  "state",
];

describe.skipIf(!enabled)(
  "a product's cut-out as the page sees it (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const products = await import("@/server/product-repository");
    const { Product } = await import("@/domain/product");
    const { productCutout } = await import("@/server/cutout-view");
    const { cutoutPanel } = await import("@/lib/cutout-words");

    const run = randomUUID().slice(0, 8);
    const OWN = `test-view-${run}`;
    const OTHER = `test-view-other-${run}`;
    let makerId = "";
    let owner: CurrentMaker;
    let member: CurrentMaker;
    let made = 0;

    const photoAt = (name: string) =>
      `https://stub.local/products/${run}-${name}.png`;
    const maskAt = (name: string) =>
      `https://stub.local/masks/${run}-${name}.png`;

    async function product(
      source: { kind: "photo"; assetUrl: string } | { kind: "form" },
      sku = `VIEW-${run}-${made++}`,
    ) {
      const [saved] = await products.upsertProducts({ id: makerId }, [
        Product.parse({
          id: `pkg:${sku}`,
          sku,
          name: `Round coaster ${sku}`,
          family: "Kitchen",
          dimensions: { w: 4, h: 4, unit: "in" },
          shape: "round",
          material: "cork",
          treatment: "engraved",
          colours: [{ key: "cork", name: "Cork", face: "#C9A27A" }],
          defaultColour: "cork",
          typography: { family: "Fraunces" },
          source,
        }),
      ]);
      return { id: saved.id, sku };
    }

    // A photo product with one cut-out row in the given state.
    async function withRow(
      name: string,
      row: {
        status: string;
        segmenter?: string;
        maskUrl?: string;
        error?: string;
        photoUrl?: string;
      },
    ) {
      const p = await product({ kind: "photo", assetUrl: photoAt(name) });
      await db.photoCutout.create({
        data: {
          makerId,
          productId: p.id,
          photoUrl: row.photoUrl ?? photoAt(name),
          status: row.status,
          segmenter: row.segmenter ?? OWN,
          maskUrl: row.maskUrl ?? null,
          error: row.error ?? null,
          ...(row.status === "running"
            ? {
                attempt: 1,
                leaseToken: `lease-${randomUUID()}`,
                leaseUntil: new Date(Date.now() + 3_600_000),
                startedAt: new Date(),
              }
            : {}),
        },
      });
      return p;
    }

    // The view each of the two is handed; the test fails where they differ.
    async function seenBy(productId: string) {
      const [asOwner, asMember] = [
        await productCutout(owner, productId),
        await productCutout(member, productId),
      ];
      expect(asMember).toEqual(asOwner);
      if (asOwner !== null) {
        expect(Object.keys(asOwner).sort()).toEqual(KEYS);
        // Nothing of the row, the disk or the reader rides along.
        expect(JSON.stringify(asOwner)).not.toMatch(
          /lease|\.kiln|\.onnx|makerId|member|owner/i,
        );
      }
      return asOwner;
    }

    beforeAll(async () => {
      world.segmenter = OWN;
      const row = await db.maker.create({
        data: { slug: `cutout-view-${run}`, name: "Cut-out view" },
        select: { id: true, slug: true, name: true },
      });
      makerId = row.id;
      owner = {
        ...row,
        member: {
          id: `m-owner-${run}`,
          userId: `u-owner-${run}`,
          role: "owner",
        },
      };
      member = {
        ...row,
        member: {
          id: `m-member-${run}`,
          userId: `u-member-${run}`,
          role: "member",
        },
      };
    });

    beforeEach(() => {
      world.mode = "fake";
      world.segmenter = OWN;
      world.modelPresent = true;
    });

    afterAll(async () => {
      // A product takes its cut-outs with it.
      await db.product.deleteMany({ where: { makerId } });
      await db.maker.delete({ where: { id: makerId } });
    });

    it("a product with no photo, and an id nobody has: no view at all", async () => {
      const typed = await product({ kind: "form" });
      expect(await seenBy(typed.id)).toBeNull();
      expect(await seenBy("nobody-has-this")).toBeNull();
    });

    it("a photo never cut out", async () => {
      const p = await product({ kind: "photo", assetUrl: photoAt("never") });
      expect(await seenBy(p.id)).toEqual({
        photoUrl: photoAt("never"),
        state: "none",
        maskUrl: null,
        segmenter: OWN,
        reason: null,
        modelReady: expect.any(Boolean),
      });
    });

    it("never cut out on the local model: whether its file is there yet", async () => {
      world.mode = "local";
      const p = await product({ kind: "photo", assetUrl: photoAt("model") });
      world.modelPresent = false;
      expect(await seenBy(p.id)).toMatchObject({
        state: "none",
        modelReady: false,
      });
      world.modelPresent = true;
      expect(await seenBy(p.id)).toMatchObject({
        state: "none",
        modelReady: true,
      });
    });

    it("queued, then running", async () => {
      const queued = await withRow("queued", { status: "queued" });
      expect(await seenBy(queued.id)).toMatchObject({
        photoUrl: photoAt("queued"),
        state: "queued",
        maskUrl: null,
        segmenter: OWN,
        reason: null,
      });
      const running = await withRow("running", { status: "running" });
      expect(await seenBy(running.id)).toMatchObject({
        photoUrl: photoAt("running"),
        state: "running",
        maskUrl: null,
        reason: null,
      });
    });

    it("done: the mask's address, and who cut it out", async () => {
      const p = await withRow("done", {
        status: "done",
        maskUrl: maskAt("done"),
      });
      expect(await seenBy(p.id)).toMatchObject({
        photoUrl: photoAt("done"),
        state: "done",
        maskUrl: maskAt("done"),
        segmenter: OWN,
        reason: null,
      });
    });

    it("failed: the reason's code, for the words to be made from, and no mask", async () => {
      for (const code of ["model-unreachable", "photo", "timeout", "stopped"]) {
        const p = await withRow(`failed-${code}`, {
          status: "failed",
          error: code,
        });
        expect(await seenBy(p.id)).toMatchObject({
          state: "failed",
          reason: code,
          maskUrl: null,
        });
      }
    });

    // Reason by reader: the owner and a member are each handed the code, and
    // each reads the same sentence with the way out, on the page's first
    // render and through the poll (both are this view).
    const DEAD_PROCESS: [code: string, reads: string][] = [
      [
        "memory",
        "Kiln could not cut out this photo: the machine stopped it, most likely for lack of memory. A cut-out needs about 8 GB free while it runs. Try again; if it happens again, ask whoever runs this Kiln.",
      ],
      [
        "crashed",
        "Kiln could not cut out this photo: its cut-out process stopped before it answered. Try again; if it happens again, tell whoever runs this Kiln.",
      ],
      [
        "timeout",
        "Kiln could not cut out this photo: it took longer than two minutes. Try again; if it happens again, the server may be short of memory.",
      ],
      [
        "runtime",
        "Kiln could not cut out this photo: this machine cannot run Kiln's cut-out model. Ask whoever runs this Kiln to read the README's Cut-out section.",
      ],
      [
        "stopped",
        "Kiln could not cut out this photo: Kiln stopped twice while cutting it out. Try again; if it happens again, the server may be short of memory.",
      ],
    ];

    for (const [code, reads] of DEAD_PROCESS) {
      for (const reader of ["owner", "member"] as const) {
        it(`failed as ${code}, read by the ${reader}: the code, its sentence and Try again`, async () => {
          const p = await withRow(`dead-${code}-${reader}`, {
            status: "failed",
            error: code,
          });
          const view = await productCutout(
            reader === "owner" ? owner : member,
            p.id,
          );
          if (!view) throw new Error("no view for a photo product");
          expect(view).toEqual({
            photoUrl: photoAt(`dead-${code}-${reader}`),
            state: "failed",
            maskUrl: null,
            segmenter: OWN,
            reason: code,
            modelReady: true,
          });
          // The browser is handed the code and nothing of how the process
          // ended: that stays in the server's log.
          expect(Object.keys(view).sort()).toEqual(KEYS);
          expect(JSON.stringify(view)).not.toMatch(
            /signal|SIGKILL|exit|stderr|maxRss|peak|pid/i,
          );
          const panel = cutoutPanel(view);
          expect(panel.sentence.replaceAll("`", "")).toBe(reads);
          expect(panel.button).toEqual({
            label: "Try again",
            testId: "cutout-retry",
          });
        });
      }
    }

    it("a photo replaced and saved since: never cut out, and the old mask is not shown", async () => {
      const p = await withRow("old", {
        status: "done",
        maskUrl: maskAt("old"),
      });
      expect(await seenBy(p.id)).toMatchObject({ state: "done" });

      await product({ kind: "photo", assetUrl: photoAt("new") }, p.sku);
      const view = await seenBy(p.id);
      expect(view).toMatchObject({
        photoUrl: photoAt("new"),
        state: "none",
        maskUrl: null,
        reason: null,
      });
      expect(JSON.stringify(view)).not.toContain(maskAt("old"));
      expect(JSON.stringify(view)).not.toContain(photoAt("old"));

      // A failure of the old photo's is not the new photo's either.
      const q = await withRow("old-failed", {
        status: "failed",
        error: "photo",
      });
      await product({ kind: "photo", assetUrl: photoAt("new-2") }, q.sku);
      expect(await seenBy(q.id)).toMatchObject({ state: "none", reason: null });
    });

    it("cut out by another segmenter than the one this Kiln runs: never cut out, its mask not shown", async () => {
      const p = await withRow("stand-in", {
        status: "done",
        segmenter: OTHER,
        maskUrl: maskAt("stand-in"),
      });
      const view = await seenBy(p.id);
      expect(view).toMatchObject({
        photoUrl: photoAt("stand-in"),
        state: "none",
        maskUrl: null,
        segmenter: OWN,
      });
      expect(JSON.stringify(view)).not.toContain(maskAt("stand-in"));

      // Once this Kiln runs that segmenter, the same row is its cut-out.
      world.segmenter = OTHER;
      expect(await seenBy(p.id)).toMatchObject({
        state: "done",
        maskUrl: maskAt("stand-in"),
        segmenter: OTHER,
      });
    });

    it("cut-outs turned off: off, whatever was cut out before", async () => {
      const never = await product({ kind: "photo", assetUrl: photoAt("off") });
      const done = await withRow("off-done", {
        status: "done",
        maskUrl: maskAt("off-done"),
      });
      world.mode = "off";
      expect(await seenBy(never.id)).toMatchObject({
        photoUrl: photoAt("off"),
        state: "off",
        maskUrl: null,
      });
      expect(await seenBy(done.id)).toMatchObject({
        photoUrl: photoAt("off-done"),
        state: "off",
      });
      // A product with no photo still has no panel.
      expect(await seenBy((await product({ kind: "form" })).id)).toBeNull();
    });
  },
);
