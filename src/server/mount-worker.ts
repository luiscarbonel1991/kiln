import { randomUUID } from "node:crypto";
import { hasDatabase } from "@/lib/db";
import { mockMount, providerMode } from "@/providers/mode";
import {
  type MountTurn,
  mountTurn,
  onCutoutDone,
  onMountAsked,
} from "@/server/local-turns";
import {
  mountingMakers,
  onMountGuardFree,
  serverFull,
  takeMountGuard,
} from "@/server/mount-guards";
import { mountWaitingSetting } from "@/server/mount-repository";
import {
  type ClaimedMount,
  claimMount,
  failMount,
  giveBackMount,
  type MountFailure,
  renewMountLease,
  requeueExpiredMounts,
} from "@/server/mount-task-repository";
import { withMakerKeys } from "@/server/provider-keys";

// The loop that lays photos on the settings that asked for it, in the
// server's process, beside the cut-out's and apart from the paid queue's
// worker: a mount is free and local, so it holds no paid place, and it runs as
// its studio, not as the person who bought the setting, who may have left.
// One at a time, in the place a studio's mount takes (mount-guards), so it
// never holds more than one of the server's two.
//
// A claimed row is mounted under its lease, renewed on a timer. A failure is
// tried once more, an expired lease is put back by the sweep, and a row this
// loop can no longer end (its lease gone, its time over, the server on its way
// out) is let go, with the mount told to stop between two pieces.

type Mode = ReturnType<typeof providerMode>;

export interface MountLoopDeps {
  // The provider mode this loop claims for: a mock server and a live one on
  // one database never take each other's rows.
  mode: Mode;
  // Runs a claimed row as its own studio, whoever's request woke the loop.
  asMaker?<T>(row: ClaimedMount, work: () => Promise<T>): Promise<T>;
  leaseSec: number;
  renewMs: number;
  sweepMs: number;
  // The limit of one mount, from its first read to its last write.
  timeoutMs: number;
  claimMount: typeof claimMount;
  renewMountLease: typeof renewMountLease;
  giveBackMount: typeof giveBackMount;
  failMount: typeof failMount;
  requeueExpiredMounts: typeof requeueExpiredMounts;
  // Ends the row itself, done or skipped; what it throws is tried again.
  mountWaitingSetting: typeof mountWaitingSetting;
  takeMountGuard: typeof takeMountGuard;
  mountingMakers: typeof mountingMakers;
  serverFull: typeof serverFull;
  // The turn between a mount and a cut-out (local-turns); null while a
  // cut-out has it. Without it a mount waits for no one.
  turn?: typeof mountTurn;
  log(message: string, error?: unknown): void;
}

export interface MountLoop {
  // Look at the queue now (after a setting landed).
  wake(): void;
  // Take no more rows, and give back the one in hand.
  stop(): void;
  // Resolves when nothing is running and nothing is being claimed.
  idle(): Promise<void>;
}

const TIMED_OUT = Symbol("timed out");

// A loop with no turns to take.
const NO_TURN: MountTurn = Object.assign(() => {}, { started: () => {} });

function mountOne(deps: MountLoopDeps, row: ClaimedMount) {
  // The row is no longer this loop's to end: nothing more is written for it.
  let over = false;
  const stop = new AbortController();
  let renew: ReturnType<typeof setInterval> | undefined;
  const letGo = () => {
    over = true;
    clearInterval(renew);
    stop.abort();
  };

  const fail = async (code: MountFailure, error?: unknown) => {
    // The row keeps the code; what went wrong is for whoever runs this Kiln.
    deps.log(`mount ${row.id} failed (${code})`, error);
    try {
      await deps.failMount(row.id, row.leaseToken, code);
    } catch (unwritten) {
      deps.log("a mount could not be closed", unwritten);
    }
  };

  const run = async () => {
    if (over) return;
    renew = setInterval(() => {
      void deps
        .renewMountLease(row.id, row.leaseToken, deps.leaseSec)
        .then((held) => {
          if (!held) letGo();
        })
        .catch((error) => deps.log("a mount's lease was not renewed", error));
    }, deps.renewMs);
    renew.unref?.();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), deps.timeoutMs);
    });
    try {
      const work = deps.mountWaitingSetting({ id: row.makerId }, row, {
        signal: stop.signal,
      });
      if ((await Promise.race([work, limit])) === TIMED_OUT) {
        if (!over) {
          letGo();
          await fail("timeout");
        }
        // The loop's place and the studio's are kept until the piece in hand
        // has let go, so two never hold memory at once.
        await work.catch(() => {});
      }
    } catch (error) {
      if (!over) await fail("other", error);
    } finally {
      clearTimeout(timer);
      clearInterval(renew);
      over = true;
    }
  };

  // The server is on its way out, maybe before the piece in hand is done: the
  // row is given back as if never claimed. The process often exits before that
  // is written; then the row waits for its lease to end, and the next server's
  // sweep puts it back with one of its tries used.
  const giveBack = () => {
    if (over) return;
    letGo();
    void deps
      .giveBackMount(row.id, row.leaseToken)
      .catch((error) => deps.log("a mount was not given back", error));
  };

  return { run, giveBack };
}

export function createMountLoop(deps: MountLoopDeps): MountLoop {
  let current: ReturnType<typeof mountOne> | null = null;
  let pumping = false;
  let again = false;
  let stopped = false;
  const idleWaiters: (() => void)[] = [];

  const settleIdle = () => {
    if (!current && !pumping) {
      for (const resolve of idleWaiters.splice(0)) resolve();
    }
  };

  function start(
    row: ClaimedMount,
    release: () => void,
    turn: MountTurn,
  ): void {
    const mount = mountOne(deps, row);
    current = mount;
    turn.started();
    void (deps.asMaker ? deps.asMaker(row, mount.run) : mount.run())
      .catch((error) => deps.log("a mount could not be run", error))
      .finally(() => {
        current = null;
        turn("more");
        release();
        void pump();
        settleIdle();
      });
  }

  // Claim one row when none is running and the server has a place for it. A
  // wake during a pump is not lost, however its claim ends: the pump loops
  // once more, which is what lets in a cut-out that asked meanwhile.
  async function pump(): Promise<void> {
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    do {
      again = false;
      try {
        await claimOne();
      } catch (error) {
        deps.log("the mount loop could not claim", error);
      }
    } while (again);
    pumping = false;
    settleIdle();
  }

  async function claimOne(): Promise<void> {
    if (current) return;
    // Taken before the claim: a mount that waits for a cut-out stays in the
    // queue, untouched. The cut-out's end wakes this loop.
    const turn = deps.turn ? deps.turn() : NO_TURN;
    if (!turn) return;
    // Nothing found, nothing that can run or a claim that fails: none of them
    // holds a cut-out back, nor does a loop that was stopped.
    let left: "none" | "more" = "none";
    let started = false;
    try {
      if (stopped || deps.serverFull()) return;
      const row = await deps.claimMount(
        deps.mode,
        deps.leaseSec,
        deps.mountingMakers(),
      );
      if (!row) return;
      const place = stopped ? "stopped" : deps.takeMountGuard(row.makerId);
      if (typeof place === "string") {
        // Someone clicked between the claim and this: the row waits on, and
        // another studio's may go.
        await deps.giveBackMount(row.id, row.leaseToken);
        left = "more";
        again = true;
        return;
      }
      start(row, place, turn);
      started = true;
    } finally {
      if (!started) turn(left);
    }
  }

  const sweep = setInterval(() => {
    void deps
      .requeueExpiredMounts(deps.mode)
      .then(() => pump())
      .catch((error) => deps.log("the mount sweep failed", error));
  }, deps.sweepMs);
  sweep.unref?.();

  return {
    wake: () => {
      void pump();
    },
    stop: () => {
      stopped = true;
      clearInterval(sweep);
      current?.giveBack();
    },
    idle: () =>
      new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
        settleIdle();
      }),
  };
}

const globalForLoop = globalThis as unknown as {
  kilnMountWorker?: MountLoop;
  kilnMountWorkerCode?: string;
  kilnMountWorkerStopWired?: boolean;
};

// One token per evaluation of this module, as the cut-out loop's: the next
// call under new code stops the loop and starts one that runs that code.
const LOOP_CODE = randomUUID();

// The process's mount loop (started from instrumentation, or by the first
// setting that lands), always running this code. It runs with cut-outs off
// too, so a mount that waited for one ends instead of waiting for ever. null
// without a database.
export function ensureMountWorker(): MountLoop | null {
  if (!hasDatabase()) return null;
  const running = globalForLoop.kilnMountWorker;
  if (running && globalForLoop.kilnMountWorkerCode !== LOOP_CODE) {
    running.stop();
    globalForLoop.kilnMountWorker = undefined;
    console.info("[kiln mount] the loop restarted with the current code");
  }
  if (!globalForLoop.kilnMountWorker) {
    const loop = createMountLoop({
      mode: providerMode(),
      leaseSec: 120,
      renewMs: 30_000,
      sweepMs: 20_000,
      timeoutMs: 120_000,
      // A mount asks no provider and needs no key; this only makes sure the
      // keys in reach while it runs are never another studio's.
      asMaker: (row, work) => withMakerKeys({ id: row.makerId }, work),
      claimMount,
      renewMountLease,
      giveBackMount,
      failMount,
      requeueExpiredMounts,
      mountWaitingSetting: async (maker, task, deps) => {
        await mockMount();
        return mountWaitingSetting(maker, task, deps);
      },
      takeMountGuard,
      mountingMakers,
      serverFull,
      turn: mountTurn,
      log: (message, error) =>
        console.warn(`[kiln mount] ${message}`, error ?? ""),
    });
    globalForLoop.kilnMountWorker = loop;
    globalForLoop.kilnMountWorkerCode = LOOP_CODE;
    // A row passed over because its studio was mounting does not wait for
    // the sweep.
    onMountGuardFree(() => loop.wake());
    onMountAsked(() => loop.wake());
    onCutoutDone(() => loop.wake());
    // Wired once per process: the loop of that moment answers.
    if (!globalForLoop.kilnMountWorkerStopWired) {
      globalForLoop.kilnMountWorkerStopWired = true;
      process.once("SIGTERM", () => globalForLoop.kilnMountWorker?.stop());
    }
    loop.wake();
  }
  return globalForLoop.kilnMountWorker;
}
