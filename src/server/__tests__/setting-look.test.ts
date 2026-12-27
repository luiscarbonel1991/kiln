import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A second look whose transaction runs out of time, without a database: the
// project is found, and the transaction fails as Prisma fails it.
const transaction = vi.fn();
vi.mock("@/lib/db", () => ({
  hasDatabase: () => true,
  assertDatabaseUrl: () => {},
  db: {
    project: { findFirst: vi.fn(async () => ({ id: "project-1" })) },
    $transaction: transaction,
  },
}));

const { recheckSetting, SettingRefusal } = await import(
  "@/server/setting-repository"
);

const look = () =>
  recheckSetting({ id: "maker-1" }, "project-1", {
    destinationId: "etsy",
    slotKey: "hero",
  });
const prismaError = (
  message: string,
  code: string,
  meta?: Record<string, unknown>,
) =>
  new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta,
  });

beforeEach(() => {
  transaction.mockReset();
});

describe("a second look that runs out of time", () => {
  it("a transaction past its time, or one that could not start, is refused in the maker's words", async () => {
    for (const thrown of [
      prismaError(
        "Transaction API error: Transaction already closed: A query cannot be executed on an expired transaction.",
        "P2028",
      ),
      prismaError(
        "Transaction API error: Unable to start a transaction in the given time.",
        "P2028",
      ),
      new Error("Transaction already closed: the commit came too late."),
    ]) {
      transaction.mockRejectedValueOnce(thrown);
      const refused = await look().catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SettingRefusal);
      expect((refused as Error).message).toBe(
        "Kiln could not finish looking; try again in a moment.",
      );
    }
  });

  it("one that met another transaction on the project's row is refused in the same words", async () => {
    const raw = (originalCode: string, kind: string) =>
      prismaError(`Raw query failed. Code: \`${originalCode}\`.`, "P2010", {
        driverAdapterError: {
          name: "DriverAdapterError",
          cause: { originalCode, kind },
        },
      });
    for (const thrown of [
      // A wait past its limit and a deadlock, in raw SQL.
      raw("55P03", "postgres"),
      raw("40P01", "TransactionWriteConflict"),
      // A deadlock in a model call.
      prismaError(
        "Transaction failed due to a write conflict or a deadlock. Please retry your transaction",
        "P2034",
      ),
    ]) {
      transaction.mockRejectedValueOnce(thrown);
      const refused = await look().catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SettingRefusal);
      expect((refused as Error).message).toBe(
        "Kiln could not finish looking; try again in a moment.",
      );
    }
    // Raw SQL that failed for another reason is not a lock.
    const other = raw("42703", "ColumnNotFound");
    transaction.mockRejectedValueOnce(other);
    await expect(look()).rejects.toBe(other);
  });

  it("a refusal of its own passes as it is, and any other error is not dressed up", async () => {
    transaction.mockRejectedValueOnce(
      new SettingRefusal("This frame has no setting to look at."),
    );
    await expect(look()).rejects.toThrow(
      "This frame has no setting to look at.",
    );
    const other = prismaError("Unique constraint failed", "P2002");
    transaction.mockRejectedValueOnce(other);
    await expect(look()).rejects.toBe(other);
  });
});
