import { isValidElement } from "react";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { saveRealism } from "@/server/__tests__/fixtures/realism-project";
import {
  closeSettingStudio,
  markerRecord,
  plannedProject,
  SETTING_URL,
  settingJob,
  settingProduct,
} from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// The project's page follows the queue by the state it was made with: a mount
// that ends while the page is being read must be on the board or still
// followed (the throwaway Postgres; see project-repository.db.test.ts).
const world = vi.hoisted(() => ({
  maker: null as unknown,
  // Runs once, after the first of the page's two reads.
  between: null as (() => Promise<void>) | null,
}));
const thenBetween = async <T>(read: Promise<T>): Promise<T> => {
  const answer = await read;
  const run = world.between;
  world.between = null;
  await run?.();
  return answer;
};
vi.mock("@/server/session", async (original) => ({
  ...(await original<typeof import("@/server/session")>()),
  requireMaker: async () => world.maker,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/projects/p",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));
vi.mock("@/server/project-repository", async (original) => {
  const real = await original<typeof import("@/server/project-repository")>();
  return {
    ...real,
    loadProjectBoard: (...args: Parameters<typeof real.loadProjectBoard>) =>
      thenBetween(real.loadProjectBoard(...args)),
  };
});
vi.mock("@/server/generation-repository", async (original) => {
  const real =
    await original<typeof import("@/server/generation-repository")>();
  return {
    ...real,
    projectGenerationState: (
      ...args: Parameters<typeof real.projectGenerationState>
    ) => thenBetween(real.projectGenerationState(...args)),
  };
});

// What the page hands the board, found in the tree it returns.
interface Handed {
  board: { cards: { id: string; outputs: string[] }[] };
  generation: { active: boolean };
}
function handed(node: unknown): Handed | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = handed(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = node.props as Record<string, unknown>;
  if ("generation" in props && "board" in props) {
    return props as unknown as Handed;
  }
  return handed(props.children);
}

const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)(
  "the order the project's page reads in (database)",
  { timeout: 30_000 },
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const Board = (await import("@/app/projects/[id]/page")).default;
    const stamp = Date.now();
    const HERO = "etsy.hero";
    const url = (name: string) =>
      `https://stub.local/takes/${stamp}/${name}.png`;

    let a: Studio;
    let b: Studio;
    beforeAll(async () => {
      a = await openStudio(`reads-a-${stamp}`);
      b = await openStudio(`reads-b-${stamp}`);
    });
    afterAll(async () => {
      await closeSettingStudio(a);
      await closeSettingStudio(b);
    });
    beforeEach(() => {
      world.between = null;
    });

    const page = async (studio: Studio, id: string) => {
      world.maker = { ...studio.as(studio.ana), slug: "s", name: "Studio" };
      return handed(
        await Board({
          params: Promise.resolve({ id }),
          searchParams: Promise.resolve({}),
        } as never),
      );
    };
    let count = 0;
    // A composed frame, with an old take unless told otherwise, whose setting
    // landed and is being mounted.
    const mounting = async (outputs = [url("old")]) => {
      const tag = `reads-${stamp}-${++count}`;
      const product = await settingProduct(a, `READS-${stamp}-${count}`, {
        source: { kind: "photo", assetUrl: `https://stub.local/${tag}.png` },
      });
      const projectId = await plannedProject(a, product);
      await saveRealism(projectId, { frames: { [HERO]: "composed" } });
      const { jobId } = await settingJob(a, {
        mode: "live",
        projectId,
        cardId: `setting:${HERO}`,
        status: "done",
        outputUrl: SETTING_URL(tag),
        marker: markerRecord("found", tag),
      });
      await db.card.updateMany({
        where: { projectId, cardId: HERO },
        data: { outputs, status: "done" },
      });
      const task = await db.mountTask.create({
        data: {
          makerId: a.makerId,
          projectId,
          cardId: HERO,
          settingJobId: jobId,
          mode: "live",
          status: "running",
          attempt: 1,
        },
        select: { id: true },
      });
      // Ends once, between the two reads of the next one who reads.
      world.between = async () => {
        await db.$transaction([
          db.card.updateMany({
            where: { projectId, cardId: HERO },
            data: { outputs: [url("mounted"), ...outputs] },
          }),
          db.mountTask.update({
            where: { id: task.id },
            data: { status: "done", finishedAt: new Date() },
          }),
        ]);
      };
      return projectId;
    };

    it("a mount that ends between the page's two reads is on the board, or the page still follows it", async () => {
      const projectId = await mounting();
      const seen = await page(a, projectId);
      expect(world.between).toBeNull();
      const hero = seen?.board.cards.find((c) => c.id === HERO);
      const settled = hero?.outputs[0] === url("mounted");
      expect(settled || seen?.generation.active).toBe(true);
      // And once it is read again, nothing is left to follow.
      const after = await page(a, projectId);
      expect(after?.generation.active).toBe(false);
      expect(after?.board.cards.find((c) => c.id === HERO)?.outputs[0]).toBe(
        url("mounted"),
      );
    });

    it("a chat's idea for the frame reads the same way: made, or still followed", async () => {
      const { sceneSuggestions } = await import(
        "@/server/chat/scene-suggestions"
      );
      const project = await mounting([]);
      const idea = {
        type: "tool-suggest_tuning",
        toolCallId: "c1",
        state: "output-available",
        input: { project, frame: HERO, why: "x", knobs: { camera: "eye" } },
        output: {},
      };
      const { c1 } = await sceneSuggestions({ id: a.makerId } as never, [
        { id: "a1", role: "assistant", parts: [idea] } as never,
      ]);
      expect(world.between).toBeNull();
      expect(c1.state).not.toBe("gone");
      expect(c1.making !== null || !c1.first).toBe(true);
    });

    it("a project that does not exist, or is another studio's, ends in not found", async () => {
      const projectId = await mounting();
      world.between = null;
      const { projectGenerationState } = await import(
        "@/server/generation-repository"
      );
      for (const id of [projectId, `none-${stamp}`]) {
        await expect(page(b, id)).rejects.toThrow("NOT FOUND");
        // What was read before the refusal holds nothing of that project.
        const read = await projectGenerationState(
          { id: b.makerId } as never,
          id,
        );
        expect(read).toMatchObject({
          jobs: {},
          cards: {},
          batch: null,
          mocks: [],
          mounts: {},
          cutout: null,
          active: false,
        });
      }
    });
  },
);
