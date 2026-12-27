import { randomUUID } from "node:crypto";
import type { CutoutReason } from "@/lib/cutout-reasons";
import { hasDatabase } from "@/lib/db";
import { env } from "@/lib/env";
import { fetchAsset, storeAsset } from "@/providers/asset-bytes";
import {
  CutoutCancelled,
  stopCutoutChildrenWithServer,
} from "@/server/cutout/child-runner";
import { type CutOut, cutOutPhoto } from "@/server/cutout/cut-out";
import { currentSegmenterId, cutoutMode } from "@/server/cutout/mode";
import { modelsDir } from "@/server/cutout/model-file";
import { pickSegmenter } from "@/server/cutout/pick";
import { CutoutFailure, type Segmenter } from "@/server/cutout/segmenter";
import {
  type ClaimedCutout,
  claimCutouts,
  completeCutout,
  failCutout,
  renewCutoutLease,
  requeueExpiredCutouts,
} from "@/server/cutout-repository";
import { cutoutTurn, refuseCutouts } from "@/server/local-turns";
import { withMakerKeys } from "@/server/provider-keys";

// The loop that cuts product photos out, in the server's process, beside
// the paid queue's worker and apart from it: it reads only PhotoCutout rows,
// asks no provider, needs no key and counts as no spend. One cut-out at a
// time: the local model holds about 8 GB while it runs, so it runs in a
// process of its own, started for one cut-out and gone after it. The loop
// keeps the claim, the photo, the mask and the row; that process is handed
// the photo's bytes and nothing else.
//
// A claimed row is run under its lease, renewed on a timer. The photo's
// address is the claimed row's (written under its studio when it was
// queued). A failure is final, a dead cut-out process included; only an
// expired lease is put back, by the sweep. A cut-out over its limit or
// without its lease is told to stop, which kills its process.

export interface CutoutLoopDeps {
  // The segmenter this loop claims for.
  segmenter: string;
  // Runs a claimed row as its own studio, whoever's request woke the loop:
  // a row never runs within another studio's keys. Without it a row runs
  // in whatever scope the loop was woken in.
  asMaker?<T>(row: ClaimedCutout, work: () => Promise<T>): Promise<T>;
  leaseSec: number;
  renewMs: number;
  sweepMs: number;
  // The limit of one segmentation. The model's first fetch is not held to
  // it: that has its own, longer limit.
  timeoutMs: number;
  claimCutouts(
    segmenter: string,
    limit: number,
    leaseSec: number,
  ): Promise<ClaimedCutout[]>;
  renewCutoutLease(
    id: string,
    token: string,
    leaseSec: number,
  ): Promise<boolean>;
  completeCutout(id: string, token: string, maskUrl: string): Promise<boolean>;
  failCutout(id: string, token: string, code: string): Promise<boolean>;
  requeueExpiredCutouts(segmenter: string): Promise<number>;
  fetchAsset(url: string): Promise<{ bytes: Uint8Array }>;
  storeAsset(bytes: Uint8Array, mime: string, prefix: string): Promise<string>;
  pickSegmenter(): Promise<Segmenter>;
  cutOutPhoto(
    bytes: Uint8Array,
    segmenter: Segmenter,
    options?: { signal?: AbortSignal },
  ): Promise<CutOut>;
  // Waits for the mounts Kiln makes by itself to let go (local-turns), and
  // gives what lets them start again. Without it a cut-out waits for no one.
  turn?(signal: AbortSignal): Promise<() => void>;
  log(message: string, error?: unknown): void;
}

export interface CutoutLoop {
  // Look at the queue now (after a row was queued).
  wake(): void;
  // Take no more rows; the one running finishes.
  stop(): void;
  // Resolves when nothing is running and nothing is being claimed.
  idle(): Promise<void>;
}

const TIMED_OUT = Symbol("timed out");

async function runCutout(
  deps: CutoutLoopDeps,
  row: ClaimedCutout,
): Promise<void> {
  // Set once the lease is gone (requeued elsewhere, or the row went with its
  // product): nothing more is written for the row.
  let lost = false;
  // The loop's word to the segmenter: stop now.
  const stop = new AbortController();
  const renew = setInterval(() => {
    void deps
      .renewCutoutLease(row.id, row.leaseToken, deps.leaseSec)
      .then((held) => {
        if (!held) {
          lost = true;
          clearInterval(renew);
          stop.abort();
        }
      })
      .catch((error) => deps.log("a cut-out's lease was not renewed", error));
  }, deps.renewMs);
  renew.unref?.();

  const fail = async (code: CutoutReason, error?: unknown) => {
    if (lost) return;
    // The row keeps the code; what went wrong is for whoever runs this Kiln.
    if (error !== undefined) {
      deps.log(`cut-out ${row.id} failed (${code})`, error);
    }
    await deps.failCutout(row.id, row.leaseToken, code);
  };

  try {
    const photo = await deps.fetchAsset(row.photoUrl);
    const segmenter = await deps.pickSegmenter();

    // Asked for here and no earlier: the lease is renewed while it waits, the
    // limit below has not started, and the model's first fetch holds no one.
    const release = await deps.turn?.(stop.signal);
    const work = (async () => {
      try {
        return await deps.cutOutPhoto(photo.bytes, segmenter, {
          signal: stop.signal,
        });
      } finally {
        release?.();
      }
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), deps.timeoutMs);
    });
    const made = await Promise.race([work, limit]).finally(() =>
      clearTimeout(timer),
    );
    if (made === TIMED_OUT) {
      clearInterval(renew);
      stop.abort();
      await fail("timeout");
      // The slot is kept until the run has let go, so two never hold memory
      // at once: at once for a cut-out process (it was just killed), later
      // for a segmenter that cannot stop, whose mask is dropped.
      await work.catch(() => {});
      return;
    }

    if (lost) return;
    const maskUrl = await deps.storeAsset(made.png, "image/png", "masks");
    if (lost) return;
    // false = the row is gone or no longer this loop's: nothing to add.
    await deps.completeCutout(row.id, row.leaseToken, maskUrl);
  } catch (error) {
    // Stopped on the server's own word (a lost lease, or the server on its
    // way out): no failure, and nothing is written. A lease nobody holds
    // expires, and the sweep puts the row back.
    if (error instanceof CutoutCancelled) return;
    if (error instanceof CutoutFailure) {
      await fail(error.code, error.cause);
    } else {
      await fail("other", error ?? new Error("a cut-out failed with no error"));
    }
  } finally {
    clearInterval(renew);
  }
}

export function createCutoutLoop(deps: CutoutLoopDeps): CutoutLoop {
  let busy = false;
  let pumping = false;
  let again = false;
  let stopped = false;
  const idleWaiters: (() => void)[] = [];

  const settleIdle = () => {
    if (!busy && !pumping) {
      for (const resolve of idleWaiters.splice(0)) resolve();
    }
  };

  // Claim one row when none is running. A wake during a pump is not lost:
  // the pump loops once more.
  async function pump(): Promise<void> {
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    try {
      do {
        again = false;
        if (stopped || busy) break;
        const [row] = await deps.claimCutouts(deps.segmenter, 1, deps.leaseSec);
        if (!row) break;
        busy = true;
        const run = () => runCutout(deps, row);
        void (deps.asMaker ? deps.asMaker(row, run) : run())
          .catch((error) => deps.log("a cut-out could not be closed", error))
          .finally(() => {
            busy = false;
            void pump();
            settleIdle();
          });
      } while (again && !stopped);
    } catch (error) {
      deps.log("the cut-out loop could not claim", error);
    } finally {
      pumping = false;
      settleIdle();
    }
  }

  const sweep = setInterval(() => {
    void deps
      .requeueExpiredCutouts(deps.segmenter)
      .then(() => pump())
      .catch((error) => deps.log("the cut-out sweep failed", error));
  }, deps.sweepMs);
  sweep.unref?.();

  return {
    wake: () => {
      void pump();
    },
    stop: () => {
      stopped = true;
      clearInterval(sweep);
    },
    idle: () =>
      new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
        settleIdle();
      }),
  };
}

const globalForLoop = globalThis as unknown as {
  kilnCutoutWorker?: CutoutLoop;
  kilnCutoutWorkerCode?: string;
};

// One token per evaluation of this module: the loop outlives a code reload
// (a globalThis singleton), so the next call under new code stops it and
// starts one that runs the current code.
const LOOP_CODE = randomUUID();

// The process's cut-out loop (started from instrumentation, or on the first
// cut-out asked for), always running this code. null without a database or
// when cut-outs are off.
export function ensureCutoutWorker(): CutoutLoop | null {
  if (!hasDatabase()) return null;
  const segmenter = currentSegmenterId();
  if (!segmenter) return null;
  const running = globalForLoop.kilnCutoutWorker;
  if (running && globalForLoop.kilnCutoutWorkerCode !== LOOP_CODE) {
    running.stop();
    globalForLoop.kilnCutoutWorker = undefined;
    console.info("[kiln cut-out] the loop restarted with the current code");
  }
  if (!globalForLoop.kilnCutoutWorker) {
    const loop = createCutoutLoop({
      segmenter,
      leaseSec: 120,
      renewMs: 30_000,
      sweepMs: 20_000,
      timeoutMs: 120_000,
      // A cut-out asks no provider and needs no key; this only makes sure
      // the keys in reach while it runs are never another studio's.
      asMaker: (row, work) => withMakerKeys({ id: row.makerId }, work),
      claimCutouts,
      renewCutoutLease,
      completeCutout,
      failCutout,
      requeueExpiredCutouts,
      fetchAsset,
      storeAsset,
      pickSegmenter: async () => {
        const started = performance.now();
        const picked = await pickSegmenter(
          cutoutMode(),
          modelsDir(env.KILN_MODELS_DIR),
        );
        if (!picked) throw new Error("cut-outs are off on this Kiln");
        // Only a fetch or a first check of the model's file takes this long.
        const seconds = (performance.now() - started) / 1000;
        if (seconds >= 1) {
          console.info(
            `[kiln cut-out] the model's file was ready after ${seconds.toFixed(1)} s`,
          );
        }
        return picked;
      },
      // What whoever runs this Kiln reads to know how long a photo takes
      // here; on the local model every one starts a process and loads the
      // model again.
      cutOutPhoto: async (bytes, picked, options) => {
        const started = performance.now();
        const made = await cutOutPhoto(bytes, picked, options);
        const seconds = (performance.now() - started) / 1000;
        console.info(
          `[kiln cut-out] a photo of ${made.width} x ${made.height} was cut out in ${seconds.toFixed(1)} s (${picked.id})`,
        );
        return made;
      },
      turn: cutoutTurn,
      log: (message, error) =>
        console.warn(`[kiln cut-out] ${message}`, error ?? ""),
    });
    globalForLoop.kilnCutoutWorker = loop;
    globalForLoop.kilnCutoutWorkerCode = LOOP_CODE;
    // Wired once per process: at the server's SIGTERM the loop of that
    // moment takes no more rows, one that waits for its turn never starts, and
    // a running cut-out process is killed. (stop() alone lets the one in hand
    // go on; a code reload calls it.)
    stopCutoutChildrenWithServer(() => {
      globalForLoop.kilnCutoutWorker?.stop();
      refuseCutouts();
    });
    loop.wake();
  }
  return globalForLoop.kilnCutoutWorker;
}
