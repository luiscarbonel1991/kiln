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
  lineArtDesign,
  lineArtDrawing,
} from "@/server/__tests__/fixtures/line-art-design";
import { mountRecord } from "@/server/__tests__/fixtures/mount-project";
import { cutPhoto } from "@/server/__tests__/fixtures/mount-tasks";
import BEFORE from "@/server/__tests__/fixtures/realism-before.json";
import {
  savedPlan,
  saveRealism,
  withRealism,
} from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  markerRecord,
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import {
  imageRequest,
  type Studio,
} from "@/server/__tests__/fixtures/studio-keys";

// What a frame set to Composed does to the queue, against the throwaway
// Postgres (see project-repository.db.test.ts): its drawn take is refused in
// the estimate and again behind the project's lock, and everything else runs
// as before. Studios of its own, a mode no worker claims and no worker
// started; every count is scoped to the projects this file makes.
const keys = vi.hoisted(() => ({ present: true }));
vi.mock("@/providers/keys", async (original) => ({
  ...(await original<typeof import("@/providers/keys")>()),
  hasProviderKey: () => keys.present,
}));
// Live while the database client is made, then a mode no worker claims.
const mode = vi.hoisted(() => ({ current: "live" }));
vi.mock("@/providers/mode", async (original) => ({
  ...(await original<typeof import("@/providers/mode")>()),
  providerMode: () => mode.current,
}));
vi.mock("@/server/generation-worker", async (original) => ({
  ...(await original<typeof import("@/server/generation-worker")>()),
  createWorker: () => ({
    wake: () => {},
    stop: () => {},
    active: () => 0,
    idle: async () => {},
  }),
}));
const board = vi.hoisted(() => ({ maker: null as unknown, refreshed: 0 }));
vi.mock("next/cache", () => ({
  refresh: () => {
    board.refreshed++;
  },
}));
vi.mock("@/server/session", () => ({ requireMaker: async () => board.maker }));

const MODE = "realism-queue-test";
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

const refused = (label: string) =>
  `"${label}" is set to Composed: make its setting on the board, or set it to Generated.`;
const HERO = refused("Marketplace hero");
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

describe.skipIf(!enabled)(
  "composed frames in the queue (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const repo = await import("@/server/generation-repository");
    const queue = await import("@/server/generation-queue");
    const projects = await import("@/server/project-repository");
    const { waitingProjectFrames } = await import("@/server/project-frames");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const { planProject, ProjectPlan, settingFrames } = await import(
      "@/domain/plan"
    );
    const { CATALOG } = await import("@/lib/recipes");
    mode.current = MODE;

    let a: Studio;
    const stamp = Date.now();
    beforeAll(async () => {
      a = await openStudio(`realq-${stamp}`);
    });
    afterAll(async () => {
      await closeSettingStudio(a);
    });
    beforeEach(() => {
      keys.present = true;
      mode.current = MODE;
    });

    let sku = 0;
    const ana = () => a.as(a.ana);
    const fresh = async (choice?: Parameters<typeof saveRealism>[1]) => {
      const product = await settingProduct(a, `REALQ-${stamp}-${++sku}`);
      const projectId = await plannedProject(a, product);
      if (choice) await saveRealism(projectId, choice);
      return projectId;
    };
    const jobsOf = (projectId: string) =>
      db.generationJob.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
      });
    const batchesOf = (projectId: string) =>
      db.generationBatch.count({ where: { projectId } });
    // The jobs a batch of these frames queues, as the click built them before
    // anyone turned a dial.
    const built = async (projectId: string, cardIds: string[]) => {
      const { cards, model } = await queue.estimateProjectCards(
        ana(),
        projectId,
        cardIds,
      );
      return {
        makerId: a.makerId,
        projectId,
        mode: MODE as "live",
        model,
        jobs: cards.map((c) => ({
          cardId: c.cardId,
          request: c.request,
          estimateMicros: c.maxMicros,
          next: c.next,
        })),
      };
    };
    // The hook, the in-use and the hero approved: what a video, a version and a
    // shared frame are made from.
    const approveAll = async (projectId: string) => {
      const plan = await savedPlan(projectId);
      await db.project.update({
        where: { id: projectId },
        data: {
          plan: plain({
            ...plan,
            destinations: plan.destinations.map((d) => ({
              ...d,
              slots: d.slots.map((s) =>
                s.fill === "scene" && !s.versionOf
                  ? {
                      ...s,
                      approvedOutput: `https://stub.local/cards/${d.destinationId}-${s.key}.png`,
                    }
                  : s,
              ),
            })),
          }),
        },
      });
    };
    const design = () =>
      projects.saveProject(
        ana(),
        lineArtDesign("Composed test design", [lineArtDrawing(0, "Outline")]),
      );

    describe("the estimate", () => {
      // realism-before.json was written by the code from before frames had a
      // realism: the plan New project made, and every price and request of it.
      // Never write it again to make this pass, unless a price, a prompt or the
      // seed was changed on purpose.
      it("an old plan's estimate and requests are the same as before", async () => {
        const product = await settingProduct(a, `REALQ-${stamp}-${++sku}`);
        // A new project still says nothing of realism, and plans the same.
        expect(
          plain(
            planProject({
              product,
              type: "launch",
              destinationIds: ["etsy", "instagram"],
              catalog: CATALOG,
            }),
          ),
        ).toEqual(BEFORE.plan);
        const projectId = await plannedProject(a, product);
        expect(plain(await savedPlan(projectId))).toEqual(BEFORE.plan);

        const state = await waitingProjectFrames(ana(), projectId);
        expect(state?.waiting).toEqual(BEFORE.waiting);
        expect(
          plain(
            await queue.estimateProjectCards(ana(), projectId, BEFORE.waiting),
          ),
        ).toEqual(BEFORE.batch);
        expect(
          await queue.sceneQuotes(ana(), projectId, BEFORE.waiting),
        ).toEqual(BEFORE.quotes);
        expect(
          plain(
            (
              await queue.estimateProjectCards(
                ana(),
                projectId,
                ["etsy.hero"],
                {
                  test: true,
                },
              )
            ).cards,
          ),
        ).toEqual(BEFORE.test);
      });

      it("a composed frame's drawn take is refused by its label, and so is its test take", async () => {
        const projectId = await fresh({ frames: { "etsy.hero": "composed" } });
        for (const test of [false, true]) {
          await expect(
            queue.estimateProjectCards(ana(), projectId, ["etsy.hero"], {
              test,
            }),
          ).rejects.toMatchObject({ reason: "not-in-plan", message: HERO });
          await expect(
            queue.enqueueProjectCards(ana(), {
              projectId,
              cardIds: ["etsy.hero"],
              ...(test ? { test } : {}),
            }),
          ).rejects.toMatchObject({ reason: "not-in-plan", message: HERO });
        }
        expect(await jobsOf(projectId)).toEqual([]);

        // By the project's default too, each by its own label.
        const all = await fresh({ project: "composed" });
        await expect(
          queue.estimateProjectCards(ana(), all, ["etsy.in-use"]),
        ).rejects.toMatchObject({ message: refused("In-use mockup") });
        // A frame that says otherwise, or stands in no place, is drawn.
        await saveRealism(all, { frames: { "etsy.in-use": "generated" } });
        const { cards } = await queue.estimateProjectCards(ana(), all, [
          "etsy.in-use",
          "etsy.gift",
        ]);
        expect(cards.map((c) => c.cardId)).toEqual([
          "etsy.in-use",
          "etsy.gift",
        ]);
      });

      it("the reason is the dial even when its provider is blocked", async () => {
        const projectId = await fresh({ frames: { "etsy.hero": "composed" } });
        mode.current = "live";
        keys.present = false;
        await expect(
          queue.estimateProjectCards(ana(), projectId, ["etsy.hero"]),
        ).rejects.toMatchObject({ reason: "not-in-plan", message: HERO });
        // A frame the model draws still reads its provider's reason.
        await expect(
          queue.estimateProjectCards(ana(), projectId, ["etsy.in-use"]),
        ).rejects.toMatchObject({ reason: "provider" });
        // Nor does a model Kiln no longer offers answer first.
        keys.present = true;
        await db.card.update({
          where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
          data: {
            model: { provider: "openai", model: "gpt-image-9", aspect: "1:1" },
          },
        });
        await expect(
          queue.estimateProjectCards(ana(), projectId, ["etsy.hero"]),
        ).rejects.toMatchObject({ reason: "not-in-plan", message: HERO });
      });

      it("one composed frame's refusal leaves the others priced", async () => {
        const projectId = await fresh({ frames: { "etsy.hero": "composed" } });
        const quotes = await queue.sceneQuotes(
          ana(),
          projectId,
          BEFORE.waiting,
        );
        expect(quotes).toEqual({
          ...BEFORE.quotes,
          "etsy.hero": { refusal: HERO },
        });
      });

      it("versions, videos, settings and a design's drawings are priced as before", async () => {
        const projectId = await fresh({ project: "composed" });
        // Its settings, one by one.
        const plan = ProjectPlan.parse(await savedPlan(projectId));
        const settings = [];
        for (const ref of settingFrames(plan)) {
          settings.push(
            await queue.estimateSetting(ana(), { projectId, ...ref }),
          );
        }
        expect(plain(settings)).toEqual(BEFORE.settings);
        // What is made from an approved scene, whatever that scene's dial.
        await approveAll(projectId);
        const { cards } = await queue.estimateProjectCards(
          ana(),
          projectId,
          BEFORE.fromApproved.map((c) => c.cardId),
        );
        expect(plain(cards)).toEqual(BEFORE.fromApproved);
        // A design has no plan and no dial.
        const drawn = await queue.estimateProjectCards(ana(), await design(), [
          "recipe-line-art-0",
        ]);
        expect(drawn.cards).toHaveLength(1);
        expect(drawn.cards[0].maxMicros).toBeGreaterThan(0);
      });
    });

    describe("behind the project's lock", () => {
      const composed = (projectId: string, frame: string) =>
        projects.changePlan(ana(), projectId, (plan) =>
          ProjectPlan.parse(
            withRealism(plan as unknown as Parameters<typeof withRealism>[0], {
              frames: { [frame]: "composed" },
            }),
          ),
        );

      it("a dial turned while the queue waits for the project's row refuses the take", {
        timeout: 30_000,
      }, async () => {
        const projectId = await fresh();
        const batch = await built(projectId, ["etsy.hero"]);
        const turned = withRealism(await savedPlan(projectId), {
          frames: { "etsy.hero": "composed" },
        });
        const before = await repo.budget(a.makerId);
        let asked: Promise<unknown> = Promise.resolve();
        const onProject = /FROM "Project"[\s\S]*FOR UPDATE/;
        await db.$transaction(
          async (tx) => {
            // The dial holds the project's row, its change not yet committed.
            await tx.$queryRaw`
            SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
            await tx.project.update({
              where: { id: projectId },
              data: { plan: plain(turned) },
            });
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid()::int AS "pid"`;
            asked = repo.enqueueBatch(batch).then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );
            // Until the queue is seen waiting on this very transaction: never
            // a fixed time, so a slow machine proves the same. The activity can
            // still show the statement before the one that waits: read again.
            const deadline = Date.now() + 15_000;
            let seen = "nothing";
            for (;;) {
              const blocked = await db.$queryRaw<{ query: string }[]>`
              SELECT "query" FROM pg_stat_activity
              WHERE ${pid}::int = ANY(pg_blocking_pids("pid"))`;
              if (blocked.some((b) => onProject.test(b.query))) break;
              if (blocked.length > 0) seen = blocked[0].query;
              if (Date.now() > deadline) {
                throw new Error(
                  `the queue was never seen waiting for the project's row; last seen waiting: ${seen}`,
                );
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          },
          { timeout: 20_000 },
        );
        expect(await asked).toMatchObject({
          error: { reason: "not-in-plan", message: HERO },
        });
        expect(await jobsOf(projectId)).toEqual([]);
        expect(await batchesOf(projectId)).toBe(0);
        expect(await repo.budget(a.makerId)).toEqual(before);
      });

      it("a dial and a take sent at once end in one of two states", {
        timeout: 60_000,
      }, async () => {
        for (let round = 0; round < 6; round++) {
          const projectId = await fresh();
          const batch = await built(projectId, ["etsy.hero"]);
          const dial = () => composed(projectId, "etsy.hero");
          const take = () => repo.enqueueBatch(batch);
          // Each goes first half of the time.
          const [turned, queued] =
            round % 2 === 0
              ? await Promise.allSettled([dial(), take()])
              : (await Promise.allSettled([take(), dial()])).reverse();
          expect(turned.status).toBe("fulfilled");
          expect(
            (await savedPlan(projectId)).destinations[0].slots.find(
              (s) => s.key === "hero",
            ),
          ).toMatchObject({ realism: "composed" });
          const jobs = await jobsOf(projectId);
          if (queued.status === "fulfilled") {
            expect(jobs.map((j) => [j.cardId, j.status])).toEqual([
              ["etsy.hero", "queued"],
            ]);
          } else {
            expect(queued.reason).toMatchObject({ message: HERO });
            expect(jobs).toEqual([]);
          }
          // Either way, no second one can be bought now.
          await expect(repo.enqueueBatch(batch)).rejects.toMatchObject({
            reason: "not-in-plan",
            message: HERO,
          });
        }
      });

      it("a job queued before the dial turned finishes and lands on the card", async () => {
        const projectId = await fresh();
        const { batchId } = await repo.enqueueBatch(
          await built(projectId, ["etsy.hero"]),
        );
        await saveRealism(projectId, { frames: { "etsy.hero": "composed" } });
        const [job] = await db.generationJob.findMany({ where: { batchId } });
        await db.generationJob.update({
          where: { id: job.id },
          data: {
            status: "running",
            attempt: 1,
            leaseToken: `lease-${stamp}`,
            leaseUntil: new Date(Date.now() + 120_000),
            callStartedAt: new Date(),
          },
        });
        const url = `https://stub.local/cards/realq-${stamp}.png`;
        expect(await repo.completeJob(job.id, `lease-${stamp}`, url)).toBe(
          true,
        );
        const card = await db.card.findUniqueOrThrow({
          where: { projectId_cardId: { projectId, cardId: "etsy.hero" } },
        });
        expect(card).toMatchObject({ status: "done", outputs: [url] });
        // It is approved like any take: the dial is about the next one.
        await projects.setSlotApproval(
          ana(),
          projectId,
          { destinationId: "etsy", slotKey: "hero" },
          true,
        );
        expect(
          (await savedPlan(projectId)).destinations[0].slots.find(
            (s) => s.key === "hero",
          ),
        ).toMatchObject({ realism: "composed", approvedOutput: url });
      });

      it("an old tab's refused take refreshes its board", async () => {
        const { enqueueGenerationAction } = await import(
          "@/app/actions/generation"
        );
        const projectId = await fresh({ frames: { "etsy.hero": "composed" } });
        board.maker = { ...ana(), slug: "s", name: "Studio" };
        board.refreshed = 0;
        expect(
          await enqueueGenerationAction({
            projectId,
            cardIds: ["etsy.hero"],
            shownMaxMicros: 1_000_000,
          }),
        ).toEqual({ error: HERO, planChanged: true });
        expect(board.refreshed).toBe(1);
        // A price that rose is not the plan's doing: no refresh, no mark.
        const refused = await enqueueGenerationAction({
          projectId,
          cardIds: ["etsy.in-use"],
          shownMaxMicros: 1,
        });
        expect(Object.keys(refused)).toEqual(["error"]);
        expect(board.refreshed).toBe(1);
        expect(await jobsOf(projectId)).toEqual([]);
      });

      it("a batch with one composed frame queues nothing", async () => {
        const projectId = await fresh();
        const batch = await built(projectId, [
          "etsy.detail",
          "etsy.in-use",
          "etsy.gift",
        ]);
        await saveRealism(projectId, { frames: { "etsy.in-use": "composed" } });
        const before = await repo.budget(a.makerId);
        await expect(repo.enqueueBatch(batch)).rejects.toMatchObject({
          reason: "not-in-plan",
          message: refused("In-use mockup"),
        });
        expect(await jobsOf(projectId)).toEqual([]);
        expect(await batchesOf(projectId)).toBe(0);
        expect(await repo.budget(a.makerId)).toEqual(before);
      });

      it("a setting, a video, a version and a design's drawing still queue in a composed project", async () => {
        const projectId = await fresh({ project: "composed" });
        await cutPhoto(a, projectId);
        const hero = { destinationId: "etsy", slotKey: "hero" };
        const { maxMicros } = await queue.estimateSetting(ana(), {
          projectId,
          ...hero,
        });
        await queue.enqueueSetting(ana(), {
          projectId,
          ...hero,
          shownMaxMicros: maxMicros,
          mounts: true,
          ended: null,
        });
        await approveAll(projectId);
        await queue.enqueueProjectCards(ana(), {
          projectId,
          cardIds: ["etsy.video", "instagram.story"],
        });
        // And a scene the model draws, there or by its own choice.
        await saveRealism(projectId, {
          frames: { "etsy.in-use": "generated" },
        });
        await queue.enqueueProjectCards(ana(), {
          projectId,
          cardIds: ["etsy.gift", "etsy.in-use"],
        });
        expect((await jobsOf(projectId)).map((j) => j.cardId).sort()).toEqual([
          "etsy.gift",
          "etsy.in-use",
          "etsy.video",
          "instagram.story",
          "setting:etsy.hero",
        ]);
        const drawing = await design();
        await queue.enqueueProjectCards(ana(), {
          projectId: drawing,
          cardIds: ["recipe-line-art-0"],
        });
        expect(await jobsOf(drawing)).toHaveLength(1);
      });

      it("the cap refuses with the same words", async () => {
        const projectId = await fresh({ frames: { "etsy.hero": "composed" } });
        await cutPhoto(a, projectId);
        await db.maker.update({
          where: { id: a.makerId },
          data: { monthlyCapCents: 0 },
        });
        mode.current = "live";
        try {
          for (const [person, words] of [
            [a.ana, "This batch would go over this month's spending cap."],
            [a.bob, "Over this month's limit: ask Ana."],
          ] as const) {
            await expect(
              queue.enqueueProjectCards(a.as(person), {
                projectId,
                cardIds: ["etsy.in-use"],
              }),
            ).rejects.toMatchObject({ reason: "cap", message: words });
            await expect(
              queue.enqueueSetting(a.as(person), {
                projectId,
                destinationId: "etsy",
                slotKey: "hero",
                shownMaxMicros: 10_000_000,
                mounts: true,
                ended: null,
              }),
            ).rejects.toMatchObject({ reason: "cap", message: words });
            // The dial answers before the cap, which a take of it never meets.
            await expect(
              queue.enqueueProjectCards(a.as(person), {
                projectId,
                cardIds: ["etsy.hero"],
              }),
            ).rejects.toMatchObject({ reason: "not-in-plan", message: HERO });
          }
        } finally {
          mode.current = MODE;
          await db.maker.update({
            where: { id: a.makerId },
            data: { monthlyCapCents: 10_000 },
          });
        }
        expect(await jobsOf(projectId)).toEqual([]);
      });
    });

    // What the board, the delivery's README and the Etsy draft say of a take is
    // read from these three, by the take's own record.
    it("what is known of a take does not move with its frame's dial", async () => {
      const product = await settingProduct(a, `REALQ-${stamp}-${++sku}`);
      const projectId = await plannedProject(a, product);
      const drawn = `https://stub.local/cards/drawn-${stamp}.png`;
      const mounted = `https://stub.local/mounts/mounted-${stamp}.png`;
      await settingJob(a, {
        mode: "mock",
        projectId,
        cardId: "etsy.in-use",
        status: "done",
        outputUrl: drawn,
        request: imageRequest("openai", "etsy.in-use"),
      });
      const { jobId } = await settingJob(a, {
        mode: "mock",
        projectId,
        cardId: "setting:etsy.hero",
        status: "done",
        outputUrl: SETTING_URL(`rec-${stamp}`),
        marker: markerRecord("found", `rec-${stamp}`),
      });
      await db.productMount.create({
        data: {
          makerId: a.makerId,
          projectId,
          cardId: "etsy.hero",
          settingJobId: jobId,
          cutoutId: "cutout-1",
          outputUrl: mounted,
          record: mountRecord(),
        },
      });
      const takes = [drawn, mounted];
      const known = async () => ({
        facts: await repo.outputFacts(ana(), projectId, takes),
        sources: await repo.outputSources(ana(), projectId, takes),
        mocks: await repo.mockTakes(ana(), projectId, takes),
      });
      const before = await known();
      expect(before.facts.get(mounted)).toMatchObject({ composed: true });
      expect(before.facts.get(drawn)).toMatchObject({ composed: false });
      const choices: Parameters<typeof saveRealism>[1][] = [
        { project: "composed" },
        { frames: { "etsy.hero": "generated" } },
        { project: null, frames: { "etsy.in-use": "composed" } },
      ];
      for (const choice of choices) {
        await saveRealism(projectId, choice);
        expect(await known()).toEqual(before);
      }
    });

    describe("an agent's quote", () => {
      const agent = () => ({
        maker: a.as(),
        tokenId: `realq-${stamp}`,
        tokenName: "Agent",
        canSpend: true,
      });
      const call = async (name: string, args: unknown) => {
        const { TOOLS } = await import("@/server/tools");
        const { callTool } = await import("@/server/tools/registry");
        return callTool(TOOLS, name, args, agent());
      };
      const quotesOf = () =>
        db.spendQuote.count({ where: { makerId: a.makerId } });
      afterAll(async () => {
        await db.spendQuote.deleteMany({ where: { makerId: a.makerId } });
      });

      it("a quote made before the dial turned buys nothing", async () => {
        const projectId = await fresh();
        const quoted = await call("quote", {
          action: "generate",
          project: projectId,
          frames: ["etsy.hero", "etsy.gift"],
        });
        expect(quoted).toMatchObject({ ok: true });
        const id = quoted.ok
          ? (quoted.output.data as { quote: string }).quote
          : "";
        await saveRealism(projectId, { frames: { "etsy.hero": "composed" } });
        expect(await call("generate", { quote: id })).toEqual({
          ok: false,
          error: HERO,
        });
        expect(await jobsOf(projectId)).toEqual([]);
        expect(await batchesOf(projectId)).toBe(0);
      });

      it("what waits is quoted without the composed frames, which are listed; one named is refused", async () => {
        const projectId = await fresh({ project: "composed" });
        const answer = await call("quote", {
          action: "generate",
          project: projectId,
        });
        expect(answer).toMatchObject({
          ok: true,
          output: {
            data: {
              frames: ["etsy.detail", "etsy.gift"],
              composed: [
                "etsy.hero",
                "etsy.in-use",
                "etsy.lifestyle",
                "instagram.hook",
              ],
            },
          },
        });
        const made = await quotesOf();
        expect(
          await call("quote", {
            action: "generate",
            project: projectId,
            frames: ["etsy.gift", "etsy.hero"],
          }),
        ).toEqual({ ok: false, error: HERO });
        expect(await quotesOf()).toBe(made);
      });
    });
  },
);
