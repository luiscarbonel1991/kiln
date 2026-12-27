import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { isLockTrouble } from "@/server/lock-trouble";

// What Prisma 7 throws when two transactions meet on a row, as read from the
// database: the raw statements and the model calls do not agree.
const thrown = (
  code: string,
  message: string,
  meta?: Record<string, unknown>,
) =>
  new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta,
  });
const raw = (originalCode: string, kind: string) =>
  thrown("P2010", `Raw query failed. Code: \`${originalCode}\`.`, {
    driverAdapterError: {
      name: "DriverAdapterError",
      cause: { originalCode, kind },
    },
  });

describe("an error that says two transactions met on a row", () => {
  it.each([
    ["a wait past its limit, in raw SQL", raw("55P03", "postgres")],
    ["a deadlock, in raw SQL", raw("40P01", "TransactionWriteConflict")],
    [
      "a deadlock, in a model call",
      thrown(
        "P2034",
        "Transaction failed due to a write conflict or a deadlock. Please retry your transaction",
      ),
    ],
    [
      "a transaction past its time",
      thrown(
        "P2028",
        "Transaction API error: A commit cannot be executed on an expired transaction.",
      ),
    ],
  ])("%s is one", (_what, error) => {
    expect(isLockTrouble(error)).toBe(true);
  });

  it.each([
    ["another failure of raw SQL", raw("42P01", "TableDoesNotExist")],
    ["raw SQL that failed with nothing to read", thrown("P2010", "failed")],
    ["a unique key taken", thrown("P2002", "Unique constraint failed")],
    ["a row that is gone", thrown("P2025", "No record was found")],
    ["any other error", new Error("storage down")],
    ["no error at all", undefined],
    ["text", "P2034"],
  ])("%s is not", (_what, error) => {
    expect(isLockTrouble(error)).toBe(false);
  });
});
