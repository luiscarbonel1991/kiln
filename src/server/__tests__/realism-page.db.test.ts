import type { Prisma } from "@prisma/client";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
} from "@/server/__tests__/fixtures/setting-project";
import type { Person, Studio } from "@/server/__tests__/fixtures/studio-keys";

// The project's page and its editor with a Composed frame, whole: rows in the
// throwaway Postgres (see project-repository.db.test.ts), read by the page as
// each person, and what reaches their browser. Studios of its own; the keys'
// state is handed in, and nothing is queued.
const viewer = vi.hoisted(() => ({ maker: null as unknown }));
vi.mock("@/server/session", async (original) => ({
  ...(await original<typeof import("@/server/session")>()),
  requireMaker: async () => viewer.maker,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));
const run = vi.hoisted(() => ({
  mode: "live",
  key: "works" as "works" | "none" | "rejected",
  cutoutsOff: false,
}));
vi.mock("@/providers/mode", async (original) => ({
  ...(await original<typeof import("@/providers/mode")>()),
  providerMode: () => run.mode,
}));
vi.mock("@/providers/keys", async (original) => ({
  ...(await original<typeof import("@/providers/keys")>()),
  hasProviderKey: () => run.key !== "none",
}));
// OpenAI's key as the test says; Google always works.
vi.mock("@/server/provider-health", async (original) => ({
  ...(await original<typeof import("@/server/provider-health")>()),
  providerHealth: async () =>
    (["openai", "google"] as const).map((provider) => {
      const mine = provider === "openai" ? run.key : "works";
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
    cutoutMode: () => (run.cutoutsOff ? "off" : real.cutoutMode()),
    currentSegmenterId: () =>
      run.cutoutsOff ? null : real.currentSegmenterId(),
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

const MODE = "realism-page-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)("a composed frame's page (database)", async () => {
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
  beforeEach(async () => {
    run.mode = "live";
    run.key = "works";
    run.cutoutsOff = false;
    await db.maker.update({
      where: { id: a.makerId },
      data: { monthlyCapCents: 10_000 },
    });
  });

  let count = 0;
  const fresh = async (
    input: {
      realism?: Parameters<typeof saveRealism>[1];
      cutout?: "none" | "queued" | "running" | "done" | "failed";
    } = {},
  ) => {
    const tag = `page-${stamp}-${++count}`;
    const photoUrl = `https://stub.local/products/${tag}.png`;
    const product = await settingProduct(a, `PAGE-${stamp}-${count}`, {
      source: { kind: "photo", assetUrl: photoUrl },
    });
    const projectId = await plannedProject(a, product);
    await saveRealism(
      projectId,
      input.realism ?? { frames: { "etsy.hero": "composed" } },
    );
    const { cutout = "done" } = input;
    const cutoutId =
      cutout === "none"
        ? null
        : await cutoutRow(a, {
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
  const as = (person: Person) => {
    viewer.maker = { ...a.as(person), slug: "s", name: "Studio" };
  };
  const props = (id: string) => ({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({}),
  });
  const pageOf = async (projectId: string, person: Person = a.ana) => {
    as(person);
    return renderToStaticMarkup(
      (await Board(props(projectId) as never)) as ReactElement,
    )
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      .replaceAll("&amp;", "&")
      .replaceAll("<!-- -->", "");
  };
  const heroOf = (markup: string) => {
    const at = markup.search(
      /<section aria-label="[^"]*" data-testid="slot-etsy-hero"/,
    );
    const panel = markup.slice(at, markup.indexOf("</footer>", at));
    const footer = panel.slice(panel.lastIndexOf("<footer"));
    return {
      panel,
      footer,
      step: [...footer.matchAll(/data-testid="composed-etsy-hero-([a-z]+)"/g)]
        .map((m) => m[1])
        .filter((id) => id !== "status" && id !== "alert"),
    };
  };
  const hero = async (projectId: string, person?: Person) =>
    heroOf(await pageOf(projectId, person));

  it("the cut-out's state leads before any setting is made", async () => {
    const { projectId, product, cutoutId } = await fresh({ cutout: "queued" });
    const CUTTING =
      "Your product's photo is being cut out. Come back when it is done.";
    expect(await hero(projectId)).toMatchObject({
      step: ["product"],
      footer: expect.stringContaining(CUTTING),
    });
    await db.photoCutout.update({
      where: { id: cutoutId as string },
      data: { status: "failed", error: "timeout", finishedAt: new Date() },
    });
    const failed = await hero(projectId);
    expect(failed.step).toEqual(["product"]);
    expect(failed.footer).toContain(
      "Kiln could not cut out your product's photo: it took longer than two minutes. Try again; if it happens again, this Kiln may be short of memory.",
    );
    expect(failed.footer).toContain(`href="/products/${product.id}"`);

    const never = await fresh({ cutout: "none" });
    expect(await hero(never.projectId)).toMatchObject({
      step: ["product"],
      footer: expect.stringContaining(
        "Cut out your product's photo first, on its page; it is free.",
      ),
    });
    // Nothing paid anywhere in the panel until it is done.
    for (const id of [projectId, never.projectId]) {
      expect((await hero(id)).panel).not.toMatch(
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
      const { panel, step } = await hero(projectId, person);
      expect(step).toEqual(["make"]);
      for (const id of ["composed-etsy-hero-make", "setting-etsy-hero-make"]) {
        const at = panel.indexOf(`data-testid="${id}"`);
        expect(at, id).toBeGreaterThan(-1);
        const button = panel.slice(at, panel.indexOf("</button>", at));
        for (const amount of amounts) expect(button, id).toContain(amount);
      }
    }
  });

  it("each end of a setting leads on: failed, not found, not looked at, refused, ready", async () => {
    const shown = async (over: Parameters<typeof setting>[2]) => {
      const { projectId, tag } = await fresh();
      await setting(projectId, tag, over);
      const { footer, step } = await hero(projectId);
      return { footer, step };
    };
    const failed = await shown({
      status: "failed",
      outputUrl: null,
      marker: null,
      error: "The model answered 503",
    });
    expect(failed.step).toEqual(["make"]);
    expect(failed.footer).toContain("The setting failed.");
    expect(failed.footer).toContain("503");

    for (const status of ["missing", "ambiguous", "cut-off"] as const) {
      const { footer, step } = await shown({ marker: markerRecord(status) });
      expect(step, status).toEqual(["make"]);
      expect(footer, status).toContain("Make another setting");
    }
    const unchecked = await shown({ marker: markerRecord("unchecked") });
    expect(unchecked.step).toEqual(["look"]);

    const found = markerRecord("found") as Prisma.InputJsonObject & {
      asked: object;
      found: object;
    };
    const square = await shown({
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
    });
    expect(square.step).toEqual(["make"]);
    expect(square.footer).toContain(
      "The marker came out a different shape from your product",
    );
    const resized = await shown({
      marker: {
        ...found,
        asked: { ...found.asked, size: { w: 10, h: 6, d: 0.25, unit: "in" } },
      },
    });
    expect(resized.step).toEqual(["make"]);
    expect(resized.footer).toContain(
      "Your product's size changed since this setting was made; make another setting.",
    );
    expect(resized.footer).toContain("Make another setting");

    const ready = await shown({});
    expect(ready.step).toEqual(["mount"]);
    expect(ready.footer).not.toContain("$");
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
    expect(step).toEqual(["make"]);
    expect(panel).not.toContain("A test take");
  });

  it("whether a paid step can run, by the key, the month and who reads", async () => {
    const { projectId } = await fresh();
    const { projectId: free, tag } = await fresh();
    await setting(free, tag);
    const both = async (id = projectId) => ({
      owner: await hero(id, a.ana),
      member: await hero(id, a.bob),
    });
    for (const key of ["none", "rejected"] as const) {
      run.key = key;
      const { owner, member } = await both();
      expect(owner.step, key).toEqual(["providers"]);
      expect(owner.footer).toContain("OpenAI");
      expect(member.step, key).toEqual([]);
      expect(member.footer, key).toMatch(/ask Ana/i);
      expect(member.panel, key).not.toContain("/settings#providers");
      // The state's own sentence stays.
      for (const { footer, panel } of [owner, member]) {
        expect(footer).toContain(
          "One generated scene, then your photo goes on it, free.",
        );
        expect(panel).not.toContain('data-testid="setting-etsy-hero-make"');
      }
      // The mount is free: no key is asked for.
      const mounts = await both(free);
      expect(mounts.owner.step).toEqual(["mount"]);
      expect(mounts.member.step).toEqual(["mount"]);
    }

    run.key = "works";
    await db.maker.update({
      where: { id: a.makerId },
      data: { monthlyCapCents: 1 },
    });
    const over = await both();
    expect(over.owner.footer).toMatch(
      /It could cost up to \$\d+\.\d\d, over what is left of this month's limit\. A cheaper model may fit\./,
    );
    expect(over.member.footer).toContain("Over this month's limit: ask Ana.");
    expect(over.member.footer).not.toContain("$");
    for (const { step, panel } of [over.owner, over.member]) {
      expect(step).toEqual([]);
      expect(panel).not.toContain('data-testid="setting-etsy-hero-make"');
    }

    // A mock run pays nothing: the button is there, whatever the key or cap.
    run.mode = "mock";
    run.key = "none";
    const mock = await both();
    expect(mock.owner.step).toEqual(["make"]);
    expect(mock.member.step).toEqual(["make"]);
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
      const { footer, step } = await hero(projectId, person);
      expect(footer).toContain(
        "This frame's model cannot make a setting now; pick another under Model.",
      );
      expect(step).toEqual([]);
    }
  });

  it("with cut-outs off a composed frame says how to go on, and another cannot be turned", async () => {
    run.cutoutsOff = true;
    const { projectId } = await fresh({ cutout: "none" });
    const OFF =
      "Cut-outs are off on this Kiln. Ask whoever runs it to turn them on.";
    const markup = await pageOf(projectId);
    const { footer, step } = heroOf(markup);
    expect(footer).toContain(OFF);
    expect(footer).toContain("Set this frame to Generated to make it now.");
    expect(step).toEqual([]);
    const other = markup.match(
      /<button\b[^>]*data-testid="realism-etsy-in-use-composed"[^>]*>/,
    )?.[0];
    expect(other).toMatch(/disabled=""/);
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

  it("no mask, job or plan reaches the browser, nor an amount of the month a member's", async () => {
    const { projectId, tag, cutoutId } = await fresh();
    const { jobId } = await setting(projectId, tag);
    await db.maker.update({
      where: { id: a.makerId },
      data: { monthlyCapCents: 12_345 },
    });
    const markup = await pageOf(projectId, a.bob);
    // The board was drawn, with the frame's row and step.
    expect(heroOf(markup).step).toEqual(["mount"]);
    for (const hidden of [
      MASK_URL(tag),
      `cutouts/${tag}`,
      jobId,
      cutoutId as string,
      "123.45",
    ]) {
      expect(markup, hidden).not.toContain(hidden);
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
    const shell = async (id: string) => {
      const page = (await Editor(props(id) as never)) as ReactElement<{
        children: ReactElement<{ composedCards?: string[] }>;
      }>;
      return page.props.children.props;
    };
    for (const person of [a.ana, a.bob]) {
      as(person);
      expect((await shell(projectId)).composedCards).toEqual([
        "etsy.hero",
        "etsy.lifestyle",
        "instagram.hook",
      ]);
    }
    as(a.ana);
    const plain = await fresh({ realism: {} });
    expect((await shell(plain.projectId)).composedCards).toEqual([]);
    const b = await openStudio(`page-b-${stamp}`);
    try {
      viewer.maker = { ...b.as(b.ana), slug: "b", name: "Other" };
      const theirs = await shell(projectId).then(
        (p) => p.composedCards ?? [],
        () => [],
      );
      expect(theirs).toEqual([]);
      await expect(Board(props(projectId) as never)).rejects.toThrow();
    } finally {
      await closeSettingStudio(b);
    }
  });
});
