import type { Prisma } from "@prisma/client";
import { Resvg } from "@resvg/resvg-js";
import { cutoutRow } from "@/server/__tests__/fixtures/mount-project";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// Two connections meeting on one row, for the database tests of the mounts
// Kiln owes. Nothing here waits a fixed time: a row is held by a second
// connection, and the other side goes on only once the database itself says
// who waits for whom (pg_blocking_pids), so a slow machine proves the same.
// The database is imported lazily: a file that imports this fixture still
// loads without one.

type Tx = Prisma.TransactionClient;

export interface Held {
  // The database session that holds the row.
  pid: number;
  tx: Tx;
  // Let go keeping what was written, or undoing it.
  release(): Promise<void>;
  undo(): Promise<void>;
}

class Undone extends Error {}

// Runs `work` while a second connection holds what `take` took. Whatever
// happens in between, nothing is left held.
export async function whileHeld<T>(
  take: (tx: Tx) => Promise<unknown>,
  work: (held: Held) => Promise<T>,
): Promise<T> {
  const { db } = await import("@/lib/db");
  let end: (how: "keep" | "undo") => void = () => {};
  const ending = new Promise<"keep" | "undo">((resolve) => {
    end = resolve;
  });
  let taken: (held: { pid: number; tx: Tx }) => void = () => {};
  let refused: (error: unknown) => void = () => {};
  const holding = new Promise<{ pid: number; tx: Tx }>((resolve, reject) => {
    taken = resolve;
    refused = reject;
  });
  const over = db
    .$transaction(
      async (tx) => {
        await take(tx);
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid()::int AS "pid"`;
        taken({ pid, tx });
        if ((await ending) === "undo") throw new Undone();
      },
      { timeout: 60_000 },
    )
    .catch((error: unknown) => {
      refused(error);
      if (!(error instanceof Undone)) throw error;
    });
  // Read by whoever lets go; a failure of `take` is the one `holding` throws.
  over.catch(() => {});
  const held = await holding;
  const finish = async (how: "keep" | "undo") => {
    end(how);
    await over;
  };
  try {
    return await work({
      ...held,
      release: () => finish("keep"),
      undo: () => finish("undo"),
    });
  } finally {
    await finish("undo");
  }
}

export interface Waiting {
  pid: number;
  query: string;
  // When its transaction began: another try is another transaction.
  since: string;
}

async function waitingFor(blocker: number): Promise<Waiting[]> {
  const { db } = await import("@/lib/db");
  return db.$queryRaw<Waiting[]>`
    SELECT "pid"::int AS "pid", "query", "xact_start"::text AS "since"
    FROM pg_stat_activity
    WHERE ${blocker}::int = ANY(pg_blocking_pids("pid"))`;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function ended(op: Promise<unknown>): () => boolean {
  let over = false;
  const end = () => {
    over = true;
  };
  op.then(end, end);
  return () => over;
}

// Until a statement is seen waiting for `blocker`; `op` is what should be
// waiting, so one that ends without waiting fails at once. The activity can
// still show the statement before the one that waits: read again.
export async function seenWaiting(
  blocker: number,
  statement: RegExp,
  op: Promise<unknown>,
  // Another transaction than this one's.
  besides?: Waiting,
): Promise<Waiting> {
  const over = ended(op);
  const deadline = Date.now() + 15_000;
  let seen = "nothing";
  for (;;) {
    const waiting = await waitingFor(blocker);
    const found = waiting.find(
      (w) =>
        statement.test(w.query) &&
        (!besides || w.pid !== besides.pid || w.since !== besides.since),
    );
    if (found) return found;
    if (waiting.length > 0) seen = waiting[0].query;
    if (over()) {
      throw new Error(
        `it ended without waiting for ${statement}; last seen waiting: ${seen}`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(
        `never seen waiting for ${statement}; last seen waiting: ${seen}`,
      );
    }
    await tick();
  }
}

// Every transaction seen waiting for `blocker` until `op` ends.
export async function waitsUntilOver(
  blocker: number,
  statement: RegExp,
  op: Promise<unknown>,
): Promise<Waiting[]> {
  const over = ended(op);
  const deadline = Date.now() + 20_000;
  const seen = new Map<string, Waiting>();
  while (!over()) {
    if (Date.now() > deadline) {
      throw new Error(
        `it never ended; ${seen.size} transactions seen waiting for ${statement}`,
      );
    }
    for (const w of await waitingFor(blocker)) {
      if (statement.test(w.query)) seen.set(`${w.pid} ${w.since}`, w);
    }
    await tick();
  }
  return [...seen.values()];
}

// `op` ends while `blocker` still holds what it holds: one seen waiting for
// it fails here instead of hanging.
export async function endsWithoutWaitingFor<T>(
  blocker: number,
  op: Promise<T>,
): Promise<T> {
  const over = ended(op);
  while (!over()) {
    const [waiting] = await waitingFor(blocker);
    if (waiting) throw new Error(`it waited, on: ${waiting.query}`);
    await tick();
  }
  return op;
}

// How a call ended, so that neither end is an unhandled rejection while the
// test is still arranging the other side.
export type Outcome<T> = { value: T } | { error: unknown };
export const outcome = <T>(call: Promise<T>): Promise<Outcome<T>> =>
  call.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

export async function databaseClock(): Promise<Date> {
  const { db } = await import("@/lib/db");
  const [{ at }] = await db.$queryRaw<{ at: Date }[]>`
    SELECT clock_timestamp() AS "at"`;
  return at;
}

// The cut-out of a project's product photo, as the cut-out loop leaves it:
// done by the stand-in this Kiln runs under test, unless said otherwise.
export async function cutPhoto(
  studio: Studio,
  projectId: string,
  over: Partial<Parameters<typeof cutoutRow>[1]> = {},
): Promise<string> {
  const { db } = await import("@/lib/db");
  const { product } = await db.projectProduct.findFirstOrThrow({
    where: { projectId, project: { makerId: studio.makerId } },
    select: { product: { select: { id: true, source: true } } },
  });
  return cutoutRow(studio, {
    productId: product.id,
    photoUrl: (product.source as { assetUrl: string }).assetUrl,
    status: "done",
    segmenter: "fake",
    maskUrl: "https://stub.local/masks/plaque.png",
    ...over,
  });
}

// A room with one magenta marker, or with none, as a PNG.
export function roomPng(marked = true): Uint8Array {
  const marker = marked
    ? `<rect x="400" y="370" width="225" height="135" fill="#e010e0"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#ece3d4"/><rect y="800" width="1024" height="224" fill="#b9a183"/>${marker}</svg>`;
  return new Uint8Array(new Resvg(svg).render().asPng());
}
