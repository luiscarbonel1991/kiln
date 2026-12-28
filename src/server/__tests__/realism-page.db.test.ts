import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Prisma } from "@prisma/client";
import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CUT_FIRST,
  CUTTING,
  LAYING,
  NOT_CUT,
  NOT_LAID,
  READY,
  START,
  WAITS,
} from "@/lib/__tests__/fixtures/composed-frame";
import {
  cutoutRow,
  mountRecord,
} from "@/server/__tests__/fixtures/mount-project";
import { saveRealism } from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  MASK_URL,
  markerRecord,
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
  settingRequest,
} from "@/server/__tests__/fixtures/setting-project";
import type { Person, Studio } from "@/server/__tests__/fixtures/studio-keys";

// The project's page and its editor with a Composed frame, whole: rows in the
// throwaway Postgres (see project-repository.db.test.ts), read by the page as
// each person, and what reaches their browser. Studios of its own; the keys'
// state is handed in, and nothing is queued.
//
// Who reads, the run's mode and the keys belong to each read of a page, never
// to the file: a test that ran out of time is still running beside the next.
interface World {
  maker: unknown;
  mode: "live" | "mock";
  key: "works" | "none" | "rejected";
  cutoutsOff: boolean;
}
const world = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const usual: World = {
    maker: null,
    mode: "live",
    key: "works",
    cutoutsOff: false,
  };
  const store = new AsyncLocalStorage<World>();
  return {
    now: () => store.getStore() ?? usual,
    read: <T>(over: Partial<World>, work: () => Promise<T>) =>
      store.run({ ...usual, ...over }, work),
  };
});
vi.mock("@/server/session", async (original) => ({
  ...(await original<typeof import("@/server/session")>()),
  requireMaker: async () => world.now().maker,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));
vi.mock("@/providers/mode", async (original) => ({
  ...(await original<typeof import("@/providers/mode")>()),
  providerMode: () => world.now().mode,
}));
vi.mock("@/providers/keys", async (original) => ({
  ...(await original<typeof import("@/providers/keys")>()),
  hasProviderKey: () => world.now().key !== "none",
}));
// OpenAI's key as the test says; Google always works.
vi.mock("@/server/provider-health", async (original) => ({
  ...(await original<typeof import("@/server/provider-health")>()),
  providerHealth: async () =>
    (["openai", "google"] as const).map((provider) => {
      const mine = provider === "openai" ? world.now().key : "works";
      return {
        provider,
        label: provider === "openai" ? "OpenAI" : "Google",
        keyPresent: mine !== "none",
        keyRejected: mine === "rejected",
        lastError:
          mine === "rejected"
            ? {
                at: "2026-12-20T10:00:00.000Z",
                message: "OpenAI rejected the API key",
              }
            : null,
        lastOkAt: null,
        unlisted: null,
        reach: mine === "none" ? "none" : "team",
        given: false,
      };
    }),
}));
vi.mock("@/server/cutout/mode", async (original) => {
  const real = await original<typeof import("@/server/cutout/mode")>();
  return {
    ...real,
    cutoutMode: () => (world.now().cutoutsOff ? "off" : real.cutoutMode()),
    currentSegmenterId: () =>
      world.now().cutoutsOff ? null : real.currentSegmenterId(),
  };
});
// A closed popover and a dialog are not in a static render: drawn in place.
vi.mock("@/components/projects/slot-setting", async (original) => {
  const real =
    await original<typeof import("@/components/projects/slot-setting")>();
  return { ...real, SlotSetting: real.SettingPanel };
});
vi.mock("@/components/ui/confirm-dialog", async () => {
  const { createElement: h } = await import("react");
  type Props = { testId: string; children: string };
  return {
    ConfirmDialog: ({ testId, children }: Props) =>
      h("dialog", { "data-testid": testId }, children),
  };
});

// The page as the server makes it: its own components are called, and each one
// that runs in the browser stops there with the props it is handed, as the
// server sends them.
const CLIENT = "src/components";
async function clientComponents(): Promise<Set<unknown>> {
  const root = join(import.meta.dirname, "..", "..", "..");
  const files = readdirSync(join(root, CLIENT), { recursive: true })
    .map((file) => join(CLIENT, String(file)))
    .filter(
      (file) =>
        /\.tsx$/.test(file) &&
        /^"use client"/.test(readFileSync(join(root, file), "utf8")),
    );
  const found = new Set<unknown>();
  for (const file of files) {
    const path = file.replace(/^src\//, "@/").replace(/\.tsx$/, "");
    for (const value of Object.values(await import(path))) found.add(value);
  }
  return found;
}
async function handedOver(
  node: unknown,
  client: Set<unknown>,
  handed: Record<string, unknown>[] = [],
): Promise<Record<string, unknown>[]> {
  if (Array.isArray(node)) {
    for (const child of node) await handedOver(child, client, handed);
    return handed;
  }
  if (!isValidElement(node)) return handed;
  const { type } = node;
  const props = node.props as Record<string, unknown>;
  const own = typeof type === "function" && !client.has(type);
  let made: unknown;
  let ran = false;
  if (own) {
    try {
      made = await (type as (props: unknown) => unknown)(props);
      ran = true;
    } catch {
      // It holds state: a library's component, which runs in the browser.
    }
  }
  if (ran) return handedOver(made, client, handed);
  if (typeof type !== "string") {
    handed.push(
      Object.fromEntries(
        Object.entries(props).map(([key, value]) => [
          key,
          JSON.parse(
            JSON.stringify(value ?? null, (_k, v) =>
              isValidElement(v) || typeof v === "function" ? null : v,
            ) ?? "null",
          ),
        ]),
      ),
    );
  }
  // Elements handed down are made on the server too.
  for (const value of Object.values(props)) {
    for (const child of elementsIn(value)) {
      await handedOver(child, client, handed);
    }
  }
  return handed;
}
function elementsIn(value: unknown): unknown[] {
  if (isValidElement(value)) return [value];
  if (Array.isArray(value)) return value.flatMap(elementsIn);
  return value !== null && typeof value === "object"
    ? Object.values(value).flatMap(elementsIn)
    : [];
}

const MODE = "realism-page-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

// Whole pages, read from the database and drawn: slow on a busy machine.
describe.skipIf(!enabled)(
  "a composed frame's page (database)",
  {
    timeout: 30_000,
  },
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { estimateSetting } = await import("@/server/generation-queue");
    const { currentSegmenterId } = await import("@/server/cutout/mode");
    const Board = (await import("@/app/projects/[id]/page")).default;
    const Editor = (await import("@/app/projects/[id]/editor/page")).default;

    let a: Studio;
    const stamp = Date.now();
    beforeAll(async () => {
      a = await openStudio(`page-${stamp}`);
    });
    afterAll(async () => {
      await db.productMount.deleteMany({ where: { makerId: a?.makerId } });
      await closeSettingStudio(a);
    });

    let count = 0;
    const fresh = async (
      input: {
        realism?: Parameters<typeof saveRealism>[1];
        cutout?: "none" | "queued" | "running" | "done" | "failed";
      } = {},
      studio = a,
    ) => {
      const tag = `page-${stamp}-${++count}`;
      const photoUrl = `https://stub.local/products/${tag}.png`;
      const product = await settingProduct(studio, `PAGE-${stamp}-${count}`, {
        source: { kind: "photo", assetUrl: photoUrl },
      });
      const projectId = await plannedProject(studio, product);
      await saveRealism(
        projectId,
        input.realism ?? { frames: { "etsy.hero": "composed" } },
      );
      const { cutout = "done" } = input;
      const cutoutId =
        cutout === "none"
          ? null
          : await cutoutRow(studio, {
              productId: product.id,
              photoUrl,
              status: cutout,
              segmenter: currentSegmenterId() ?? "fake",
              maskUrl: `https://stub.local/cutouts/${tag}.png`,
              error: "timeout",
            });
      return { projectId, product, tag, cutoutId };
    };
    const setting = (
      projectId: string,
      tag: string,
      over: Partial<Parameters<typeof settingJob>[1]> = {},
    ) =>
      settingJob(a, {
        mode: MODE,
        projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(tag),
        marker: markerRecord("found", tag),
        ...over,
      });
    const reader = (person: Person, studio = a) => ({
      ...studio.as(person),
      slug: "s",
      name: "Studio",
    });
    // A studio whose month allows this much, of its own: no other test reads it.
    const withCap = async <T>(
      monthlyCapCents: number,
      work: (studio: Studio) => Promise<T>,
    ): Promise<T> => {
      const studio = await openStudio(`page-cap-${stamp}`);
      try {
        await db.maker.update({
          where: { id: studio.makerId },
          data: { monthlyCapCents },
        });
        return await work(studio);
      } finally {
        await closeSettingStudio(studio);
      }
    };
    const props = (id: string) => ({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({}),
    });
    const pageOf = async (projectId: string, over: Partial<World> = {}) => {
      const markup = await world.read(
        { maker: reader(a.ana), ...over },
        async () =>
          renderToStaticMarkup(
            (await Board(props(projectId) as never)) as ReactElement,
          ),
      );
      return markup
        .replaceAll("&#x27;", "'")
        .replaceAll("&quot;", '"')
        .replaceAll("&amp;", "&")
        .replaceAll("<!-- -->", "");
    };
    const frameOf = (markup: string, frame: string) => {
      const id = frame.replace(".", "-");
      const at = markup.search(
        new RegExp(`<section aria-label="[^"]*" data-testid="slot-${id}"`),
      );
      if (at < 0) throw new Error(`no panel for ${frame}`);
      const panel = markup.slice(at, markup.indexOf("</footer>", at));
      const footer = panel.slice(panel.lastIndexOf("<footer"));
      return {
        panel,
        footer,
        step: [
          ...footer.matchAll(
            new RegExp(`data-testid="composed-${id}-([a-z]+)"`, "g"),
          ),
        ]
          .map((m) => m[1])
          .filter((key) => key !== "status" && key !== "alert"),
      };
    };
    const heroOf = (markup: string) => frameOf(markup, "etsy.hero");
    const hero = async (projectId: string, over?: Partial<World>) =>
      heroOf(await pageOf(projectId, over));

    it("the cut-out's state leads before any setting is made", async () => {
      const { projectId, product, cutoutId } = await fresh({
        cutout: "queued",
      });
      const cutting = await hero(projectId);
      expect(cutting.step).toEqual([]);
      expect(cutting.footer).toContain(CUTTING);
      await db.photoCutout.update({
        where: { id: cutoutId as string },
        data: { status: "failed", error: "timeout", finishedAt: new Date() },
      });
      const failed = await hero(projectId);
      expect([...failed.step].sort()).toEqual(["cutout", "product"]);
      expect(failed.footer).toContain(NOT_CUT);
      expect(failed.footer).toContain(
        `href="/products/${product.id}?back=${encodeURIComponent(`/projects/${projectId}?destination=etsy&frame=hero`)}#cutout"`,
      );

      const never = await hero((await fresh({ cutout: "none" })).projectId);
      expect(never.step).toEqual(["cutout"]);
      expect(never.footer).toContain(CUT_FIRST);
      // Nothing paid anywhere in the panel until it is done.
      for (const { panel } of [cutting, failed, never]) {
        expect(panel).not.toMatch(
          /data-testid="(setting|composed)-etsy-hero-make"/,
        );
      }
    });

    it("the setting's price is the one the queue asks, the same in the footer and the popover", async () => {
      const { projectId } = await fresh();
      const queued = await estimateSetting(a.as(a.ana), {
        projectId,
        destinationId: "etsy",
        slotKey: "hero",
      });
      const amounts = [queued.typicalMicros, queued.maxMicros].map((m) =>
        (m / 1_000_000).toFixed(2),
      );
      for (const person of [a.ana, a.bob]) {
        const { panel, step } = await hero(projectId, {
          maker: reader(person),
        });
        expect(step).toEqual(["make"]);
        for (const id of [
          "composed-etsy-hero-make",
          "setting-etsy-hero-make",
        ]) {
          const at = panel.indexOf(`data-testid="${id}"`);
          expect(at, id).toBeGreaterThan(-1);
          const button = panel.slice(at, panel.indexOf("</button>", at));
          for (const amount of amounts) expect(button, id).toContain(amount);
        }
      }
    });

    it("each end of a setting leads on: failed, not found, not looked at, refused, ready", async () => {
      // Four frames of one project, each at its own end, on one page.
      const shown = async (
        ends: Record<string, Partial<Parameters<typeof settingJob>[1]>>,
      ) => {
        const { projectId, tag } = await fresh({
          realism: { project: "composed" },
        });
        for (const [frame, over] of Object.entries(ends)) {
          await setting(projectId, `${tag}-${frame}`, {
            cardId: `setting:${frame}`,
            ...over,
          });
        }
        const markup = await pageOf(projectId);
        return (frame: string) => frameOf(markup, frame);
      };
      const lost = await shown({
        "etsy.hero": {
          status: "failed",
          outputUrl: null,
          marker: null,
          error: "The model answered 503",
        },
        "etsy.in-use": { marker: markerRecord("missing") },
        "etsy.lifestyle": { marker: markerRecord("ambiguous") },
        "instagram.hook": { marker: markerRecord("cut-off") },
      });
      const failed = lost("etsy.hero");
      expect(failed.step).toEqual(["make"]);
      expect(failed.footer).toContain("The setting failed.");
      expect(failed.footer).toContain("503");
      for (const frame of ["etsy.in-use", "etsy.lifestyle", "instagram.hook"]) {
        expect(lost(frame).step, frame).toEqual(["make"]);
        expect(lost(frame).footer, frame).toContain("Make another scene");
      }

      const found = markerRecord("found") as Prisma.InputJsonObject & {
        asked: object;
        found: object;
      };
      const made = await shown({
        "etsy.hero": {},
        "etsy.in-use": { marker: markerRecord("unchecked") },
        "etsy.lifestyle": {
          marker: {
            ...found,
            found: {
              ...found.found,
              box: { x: 600, y: 700, w: 412, h: 412 },
              corners: {
                tl: [600, 700],
                tr: [1011, 700],
                br: [1011, 1111],
                bl: [600, 1111],
              },
              aspect: { asked: 5 / 3, seen: 1 },
            },
          },
        },
        "instagram.hook": {
          marker: {
            ...found,
            asked: {
              ...found.asked,
              size: { w: 10, h: 6, d: 0.25, unit: "in" },
            },
          },
        },
      });
      const ready = made("etsy.hero");
      expect(ready.step).toEqual(["mount"]);
      expect(ready.footer).not.toContain("$");
      expect(made("etsy.in-use").step).toEqual(["look"]);
      const square = made("etsy.lifestyle");
      expect(square.step).toEqual(["make"]);
      expect(square.footer).toContain(
        "The marker came out a different shape from your product",
      );
      const resized = made("instagram.hook");
      expect(resized.step).toEqual(["make"]);
      expect(resized.footer).toContain(
        "Your product's size changed since this setting was made; make another setting.",
      );
      expect(resized.footer).toContain("Make another scene");
    });

    it("a mounted take over a test take is approved from the footer", async () => {
      const { projectId, tag, cutoutId } = await fresh();
      const { jobId } = await setting(projectId, tag);
      // The frame's own last job was a test take.
      await settingJob(a, {
        mode: MODE,
        projectId,
        cardId: "etsy.hero",
        status: "done",
        outputUrl: `https://stub.local/cards/${tag}.png`,
        request: { kind: "image", test: true },
      });
      const outputUrl = `https://stub.local/mounts/${tag}.png`;
      await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId,
          cardId: "etsy.hero",
          settingJobId: jobId,
          cutoutId: cutoutId as string,
          outputUrl,
          record: mountRecord(),
        },
      });
      await db.card.update({
        where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        data: { outputs: [outputUrl], status: "done" },
      });
      const { panel, footer, step } = await hero(projectId);
      expect(footer).toContain(
        "Your product is mounted: it is this frame's take now.",
      );
      expect(footer).toContain('data-testid="slot-etsy-hero-approve"');
      expect([...step].sort()).toEqual(["adjust", "make"]);
      expect(panel).not.toContain("A test take");
    });

    it("whether a paid step can run, by the key and who reads; a mount needs none", async () => {
      // The hero waits for its setting; the in-use frame has one to mount on.
      const { projectId, tag } = await fresh({
        realism: {
          frames: { "etsy.hero": "composed", "etsy.in-use": "composed" },
        },
      });
      await setting(projectId, tag, { cardId: "setting:etsy.in-use" });
      for (const key of ["none", "rejected"] as const) {
        const owner = await pageOf(projectId, { key });
        const member = await pageOf(projectId, { key, maker: reader(a.bob) });
        expect(heroOf(owner).step, key).toEqual(["providers"]);
        expect(heroOf(owner).footer).toContain("OpenAI");
        expect(heroOf(member).step, key).toEqual([]);
        expect(heroOf(member).footer, key).toMatch(/ask Ana/i);
        expect(heroOf(member).panel, key).not.toContain("/settings#providers");
        for (const markup of [owner, member]) {
          // The state's own sentence stays.
          const { footer, panel } = heroOf(markup);
          expect(footer).toContain(START);
          expect(panel).not.toContain('data-testid="setting-etsy-hero-make"');
          // The mount is free: no key is asked for.
          expect(frameOf(markup, "etsy.in-use").step).toEqual(["mount"]);
        }
      }
    });

    it("over the month's limit nothing paid is offered, unless the run is a mock", async () => {
      await withCap(1, async (studio) => {
        const { projectId } = await fresh({}, studio);
        const owner = { maker: reader(studio.ana, studio) };
        const member = { maker: reader(studio.bob, studio) };
        const mine = await hero(projectId, owner);
        expect(mine.footer).toMatch(
          /It could cost up to \$\d+\.\d\d, over what is left of this month's limit\. A cheaper model may fit\./,
        );
        const theirs = await hero(projectId, member);
        expect(theirs.footer).toContain("Over this month's limit: ask Ana.");
        expect(theirs.footer).not.toContain("$");
        for (const { step, panel } of [mine, theirs]) {
          expect(step).toEqual([]);
          expect(panel).not.toContain('data-testid="setting-etsy-hero-make"');
        }
        // A mock run pays nothing: the button is there, whatever the key or cap.
        for (const who of [owner, member]) {
          const { step } = await hero(projectId, {
            ...who,
            mode: "mock",
            key: "none",
          });
          expect(step).toEqual(["make"]);
        }
      });
    });

    it("a model with no price or retired is refused in the footer's words, for both", async () => {
      const { projectId } = await fresh();
      await db.card.update({
        where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        data: {
          model: { provider: "openai", model: "gpt-image-9", aspect: "1:1" },
        },
      });
      for (const person of [a.ana, a.bob]) {
        const { footer, step } = await hero(projectId, {
          maker: reader(person),
        });
        expect(footer).toContain(
          "This frame's model cannot make a setting now; pick another under Model.",
        );
        expect(step).toEqual([]);
      }
    });

    it("with cut-outs off a composed frame says how to go on, and none other can be turned", async () => {
      const { projectId } = await fresh({ cutout: "none" });
      const OFF =
        "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.";
      const markup = await pageOf(projectId, { cutoutsOff: true });
      const { panel, footer, step } = heroOf(markup);
      // Why, once, under the dial; the way out in the footer.
      expect(panel.split(OFF)).toHaveLength(2);
      expect(footer).not.toContain(OFF);
      expect(footer).toContain("Set this frame to Generated to make it now.");
      expect(step).toEqual([]);
      const barred = (page: string, frame: string) => {
        const { panel } = frameOf(page, frame);
        const id = `realism-${frame.replace(".", "-")}-composed`;
        expect(
          panel.match(
            new RegExp(`<button\\b[^>]*data-testid="${id}"[^>]*>`),
          )?.[0],
        ).toMatch(/disabled=""/);
        expect(panel).toContain(OFF);
      };
      barred(markup, "etsy.in-use");
      // A project still waiting for its reference has no cards to read it from.
      const bare = await fresh({ cutout: "none", realism: {} });
      await db.card.deleteMany({ where: { projectId: bare.projectId } });
      await db.masterAsset.deleteMany({
        where: { projectId: bare.projectId },
      });
      barred(await pageOf(bare.projectId, { cutoutsOff: true }), "etsy.hero");
    });

    it("the batch leaves the composed frames out and counts them", async () => {
      const { projectId } = await fresh({
        realism: {
          frames: { "etsy.hero": "composed", "instagram.hook": "composed" },
        },
      });
      const markup = await pageOf(projectId);
      const at = markup.indexOf('data-testid="generate-confirm"');
      const dialog = markup.slice(at, markup.indexOf("</dialog>", at));
      expect(dialog).toContain(
        "2 frames set to Composed are not in this batch: each is made on its own frame.",
      );
      expect(dialog).toContain("Generate 4");
      expect(dialog).not.toContain("Marketplace hero");
      expect(heroOf(markup).panel).not.toContain("slot-etsy-hero-generate");
    });

    it("neither the page nor what its client components are handed holds a mask, a job, a cut-out or an amount of a member's month", async () => {
      const client = await clientComponents();
      await withCap(12_345, async (studio) => {
        const { projectId, tag, cutoutId } = await fresh({}, studio);
        const { jobId } = await settingJob(studio, {
          mode: MODE,
          projectId,
          cardId: "setting:etsy.hero",
          status: "done",
          outputUrl: SETTING_URL(tag),
          marker: markerRecord("found", tag),
        });
        const member = { maker: reader(studio.bob, studio) };
        const markup = await pageOf(projectId, member);
        // The board was drawn, with the frame's row and step.
        expect(heroOf(markup).step).toEqual(["mount"]);

        const handed = await world.read(member, async () =>
          handedOver(await Board(props(projectId) as never), client),
        );
        // What is read is the board's own: the dial and the setting are in it.
        const hero = { projectId, destinationId: "etsy", slotKey: "hero" };
        expect(handed).toContainEqual(
          expect.objectContaining({
            ...hero,
            dial: expect.objectContaining({ value: "composed" }),
          }),
        );
        expect(handed).toContainEqual(
          expect.objectContaining({
            ...hero,
            setting: expect.objectContaining({
              image: expect.objectContaining({ url: SETTING_URL(tag) }),
            }),
          }),
        );
        const sent = JSON.stringify(handed);
        for (const hidden of [
          MASK_URL(tag),
          `cutouts/${tag}`,
          jobId,
          cutoutId as string,
          "123.45",
        ]) {
          expect(markup, hidden).not.toContain(hidden);
          expect(sent, hidden).not.toContain(hidden);
        }
        // The month's limit, in cents and in millionths of a dollar.
        expect(sent).not.toMatch(/\b(12345|123450000)\b/);
      });
    });

    it("with mounts waiting, running, failed and skipped, neither an owner's page nor a member's holds a mount, its setting, a code, a mask, a prompt or a lease", async () => {
      const client = await clientComponents();
      const { projectId, tag, cutoutId } = await fresh({
        realism: { project: "composed" },
      });
      const PROMPT = `A quiet hallway ${tag}, morning light.`;
      const LEASE = `lease-of-${tag}`;
      // One frame in each state; the codes are the two that a page's own
      // words never hold as a value.
      const FRAMES = [
        ["etsy.hero", { status: "queued" }, WAITS, []],
        [
          "etsy.in-use",
          {
            status: "running",
            attempt: 1,
            leaseToken: LEASE,
            leaseUntil: new Date(Date.now() + 120_000),
            startedAt: new Date(),
          },
          LAYING,
          [],
        ],
        [
          "etsy.lifestyle",
          { status: "failed", reason: "stopped", attempt: 2 },
          NOT_LAID,
          ["mount"],
        ],
        [
          "instagram.hook",
          { status: "skipped", reason: "newer", attempt: 1 },
          READY,
          ["mount"],
        ],
      ] as const;
      const hidden = [PROMPT, LEASE, cutoutId as string, `cutouts/${tag}`];
      for (const [frame, over] of FRAMES) {
        const own = `${tag}-${frame}`;
        const { jobId } = await setting(projectId, own, {
          cardId: `setting:${frame}`,
          marker: markerRecord("found", own),
          request: { ...settingRequest(PROMPT), mount: true },
        });
        const task = await db.mountTask.create({
          data: {
            makerId: a.makerId,
            projectId,
            cardId: frame,
            settingJobId: jobId,
            // The page's own mode: a mount of the other one is not shown.
            mode: "live",
            ...over,
          },
          select: { id: true },
        });
        hidden.push(jobId, task.id, MASK_URL(own));
      }
      for (const person of [a.ana, a.bob]) {
        const who = { maker: reader(person) };
        const markup = await pageOf(projectId, who);
        // Each state was drawn, so what follows reads a page that has them.
        for (const [frame, , words, step] of FRAMES) {
          const drawn = frameOf(markup, frame);
          expect(drawn.footer, frame).toContain(words);
          expect(drawn.step, frame).toEqual(step);
        }
        const handed = await world.read(who, async () =>
          handedOver(await Board(props(projectId) as never), client),
        );
        const sent = JSON.stringify(handed);
        expect(sent).toContain(SETTING_URL(`${tag}-etsy.hero`));
        for (const secret of hidden) {
          expect(markup, secret).not.toContain(secret);
          expect(sent, secret).not.toContain(secret);
        }
        // Neither why one failed nor why one was skipped.
        expect(sent).not.toMatch(/"(newer|stopped|settingJobId|leaseToken)"/);
      }
    });

    it("the editor is told which cards are composed, and nothing of another studio's", async () => {
      const { projectId } = await fresh({
        realism: {
          project: "composed",
          frames: { "etsy.in-use": "generated" },
        },
      });
      // What the page hands its shell, before it is drawn.
      const shell = async (id: string, maker: unknown) => {
        const page = (await world.read({ maker }, () =>
          Editor(props(id) as never),
        )) as ReactElement<{
          children: ReactElement<{ composedCards?: string[] }>;
        }>;
        return page.props.children.props;
      };
      for (const person of [a.ana, a.bob]) {
        expect((await shell(projectId, reader(person))).composedCards).toEqual([
          "etsy.hero",
          "etsy.lifestyle",
          "instagram.hook",
        ]);
      }
      const plain = await fresh({ realism: {} });
      expect(
        (await shell(plain.projectId, reader(a.ana))).composedCards,
      ).toEqual([]);
      const b = await openStudio(`page-b-${stamp}`);
      try {
        const other = reader(b.ana, b);
        const theirs = await shell(projectId, other).then(
          (p) => p.composedCards ?? [],
          () => [],
        );
        expect(theirs).toEqual([]);
        await expect(pageOf(projectId, { maker: other })).rejects.toThrow();
      } finally {
        await closeSettingStudio(b);
      }
    });
  },
);
