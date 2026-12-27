import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  composedFrame,
  mountTaskRow,
  platePhoto,
} from "@/server/__tests__/fixtures/mount-project";
import { closeSettingStudio } from "@/server/__tests__/fixtures/setting-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";
import type { ClaimedMount } from "@/server/mount-task-repository";

// A mount that waits while this server cuts a photo out, as its row reads
// (the throwaway Postgres: see isolation.db.test.ts). The cut-out is a turn
// the test holds and the mount a stand-in that only closes its row.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)(
  "a mount that waits its turn (database)",
  async () => {
    const { db } = await import("@/lib/db");
    const { openStudio } = await import(
      "@/server/__tests__/fixtures/studio-keys"
    );
    const stamp = Date.now();
    let a: Studio | undefined;

    beforeAll(async () => {
      a = await openStudio(`mntt-${stamp}`);
    });
    afterAll(async () => {
      await closeSettingStudio(a);
    });

    it("its row stays in the queue with its place, no try used, no lease and no start, and is mounted once the cut-out lets go", {
      timeout: 30_000,
    }, async () => {
      if (!a) throw new Error("no studio");
      const turns = await import("@/server/local-turns");
      const { createMountLoop } = await import("@/server/mount-worker");
      const guards = await import("@/server/mount-guards");
      const repo = await import("@/server/mount-task-repository");
      const frame = await composedFrame(a, new Map(), {
        tag: `turns-${stamp}`,
        mode: `mount-turns-${stamp}`,
        plate: platePhoto({
          width: 110,
          height: 70,
          plate: { x: 5, y: 5, w: 100, h: 60 },
        }),
        segmenter: "fake",
      });
      const task = await mountTaskRow(a, frame, "queued");
      const row = () =>
        db.mountTask.findUniqueOrThrow({ where: { id: task.id } });
      const before = await row();
      expect(before).toMatchObject({
        status: "queued",
        attempt: 0,
        leaseToken: null,
        leaseUntil: null,
        startedAt: null,
      });

      const claimMount = vi.fn(repo.claimMount);
      const requeueExpiredMounts = vi.fn(repo.requeueExpiredMounts);
      // The sweep's clock is the test's; the database answers in real time.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const loop = createMountLoop({
        mode: frame.mode as never,
        leaseSec: 120,
        renewMs: 30_000,
        sweepMs: 20_000,
        timeoutMs: 120_000,
        claimMount,
        renewMountLease: repo.renewMountLease,
        giveBackMount: repo.giveBackMount,
        failMount: repo.failMount,
        requeueExpiredMounts,
        mountWaitingSetting: async (
          _maker: { id: string },
          claimed: ClaimedMount,
        ) => {
          await db.$transaction((tx) =>
            repo.closeMount(tx, claimed.id, claimed.leaseToken),
          );
          return { kind: "mounted", outputUrl: "https://stub.local/m.png" };
        },
        takeMountGuard: guards.takeMountGuard,
        mountingMakers: guards.mountingMakers,
        serverFull: guards.serverFull,
        log: () => {},
        turn: turns.mountTurn,
      });
      // No mount loop is joined yet: the cut-out has the turn at once.
      const cutOut = await turns.cutoutTurn();
      turns.onMountAsked(() => loop.wake());
      turns.onCutoutDone(() => loop.wake());
      try {
        loop.wake();
        await loop.idle();
        for (let sweep = 1; sweep <= 3; sweep++) {
          vi.advanceTimersByTime(20_000);
          await vi.waitFor(() =>
            expect(requeueExpiredMounts).toHaveBeenCalledTimes(sweep),
          );
          await requeueExpiredMounts.mock.results[sweep - 1].value;
          await loop.idle();
        }
        expect(claimMount).not.toHaveBeenCalled();
        expect(await row()).toEqual(before);

        cutOut();
        await vi.waitFor(async () =>
          expect(await row()).toMatchObject({ status: "done" }),
        );
        const after = await row();
        expect(after.attempt).toBe(1);
        expect(after.queuedAt).toEqual(before.queuedAt);
      } finally {
        cutOut();
        loop.stop();
        await loop.idle();
        vi.useRealTimers();
      }
    });
  },
);
