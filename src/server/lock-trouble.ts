import { Prisma } from "@prisma/client";
import { z } from "zod";

// Postgres' own codes for a wait past lock_timeout and for a deadlock.
const LOCKED = new Set(["55P03", "40P01"]);

const RawFailure = z.object({
  driverAdapterError: z.object({
    cause: z.object({ originalCode: z.string() }),
  }),
});

// Whether a transaction failed only because it met another one: trying it
// again may pass. Prisma says it three ways: raw SQL as P2010 with Postgres'
// code inside, a model call as P2034, and a transaction that ran out of its
// time as P2028.
export function isLockTrouble(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2034" || error.code === "P2028") return true;
  if (error.code !== "P2010") return false;
  const raw = RawFailure.safeParse(error.meta);
  return (
    raw.success && LOCKED.has(raw.data.driverAdapterError.cause.originalCode)
  );
}
