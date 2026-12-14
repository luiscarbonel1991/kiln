import { type MountRecord, readMountRecord } from "@/domain/mount";
import { assertDatabaseUrl, db } from "@/lib/db";
import type { MakerRef } from "@/server/maker-repository";

// The one reader of mounted takes by address, apart from the mount itself
// (its ImageMagick work), so the readers of a take import no pixel code.

// The mounts among a project's takes, by address, of this studio only.
export async function mountsOf(
  maker: MakerRef,
  projectId: string,
  outputs: string[],
): Promise<Map<string, { record: MountRecord; settingJobId: string }>> {
  assertDatabaseUrl();
  if (outputs.length === 0) return new Map();
  const rows = await db.productMount.findMany({
    where: { makerId: maker.id, projectId, outputUrl: { in: outputs } },
    select: { outputUrl: true, settingJobId: true, record: true },
  });
  const out = new Map<string, { record: MountRecord; settingJobId: string }>();
  for (const row of rows) {
    const record = readMountRecord(row.record);
    if (record) {
      out.set(row.outputUrl, { record, settingJobId: row.settingJobId });
    }
  }
  return out;
}
