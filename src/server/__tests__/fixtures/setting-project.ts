import type { Prisma } from "@prisma/client";
import type { Product } from "@/domain/product";
import type { Studio } from "@/server/__tests__/fixtures/studio-keys";

// A planned project with a product, for the setting database tests: a launch
// on Etsy and Instagram, whose Etsy hero, in-use and lifestyle frames and
// Instagram hook stand in a place. Rows are written straight into the tables
// in a mode of the test's own, so no other worker claims them. The database
// is imported lazily: a file that imports this fixture still loads without
// one.

export const MARKER_ASK = {
  colour: "#ff00ff",
  colourName: "magenta",
  size: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle plaque",
  view: "front",
  camera: "eye",
  distance: "medium",
  place: "beside a front door",
} as const;

export const SETTING_URL = (tag: string) =>
  `https://stub.local/settings/${tag}.png`;
export const MASK_URL = (tag: string) => `https://stub.local/masks/${tag}.png`;

// A marker record as the worker writes it.
export function markerRecord(
  status: "found" | "missing" | "ambiguous" | "cut-off" | "unchecked",
  tag = "m",
): Prisma.InputJsonObject {
  return {
    v: 1,
    finder: "colour-1",
    status,
    asked: MARKER_ASK,
    scene: { width: 1600, height: 2000 },
    ...(status === "found"
      ? {
          found: {
            box: { x: 600, y: 700, w: 412, h: 248 },
            corners: {
              tl: [600, 700],
              tr: [1011, 700],
              br: [1011, 947],
              bl: [600, 947],
            },
            areaPx: 102_176,
            fill: 1,
            maskUrl: MASK_URL(tag),
            pxPerUnit: 82.4,
            aspect: { asked: 5 / 3, seen: 412 / 248 },
          },
        }
      : {}),
    ...(status === "ambiguous" ? { others: 1 } : { others: 0 }),
    ...(status === "unchecked" ? { why: "timeout" } : {}),
    checkedAt: "2026-12-12T10:00:00.000Z",
  };
}

export const settingRequest = (prompt = "A real photograph of a place.") => ({
  kind: "setting" as const,
  prompt,
  negative: "text, logos, people, any other magenta or pink object",
  model: {
    provider: "openai" as const,
    model: "gpt-image-2",
    aspect: "1:1",
    size: "2k" as const,
    guidance: 7.5,
    strength: 0.65,
  },
  marker: MARKER_ASK,
});

export async function settingProduct(
  studio: Studio,
  sku: string,
  over: Record<string, unknown> = {},
): Promise<Product> {
  const { Product } = await import("@/domain/product");
  const { upsertProducts } = await import("@/server/product-repository");
  const [product] = await upsertProducts(studio.as(studio.ana), [
    Product.parse({
      id: `pkg:${sku}`,
      sku,
      name: "Hallway plaque",
      family: "Home",
      dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
      shape: "rounded rectangle plaque",
      material: "birch plywood",
      treatment: "engraved",
      colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
      defaultColour: "birch",
      typography: { family: "Fraunces" },
      useContexts: ["beside a front door", "a home office desk"],
      source: { kind: "photo", assetUrl: "https://stub.local/plaque.png" },
      ...over,
    }),
  ]);
  return product;
}

// A launch on Etsy and Instagram, started as the New project flow starts it.
export async function plannedProject(
  studio: Studio,
  product: Product,
): Promise<string> {
  const { planProject } = await import("@/domain/plan");
  const { CATALOG } = await import("@/lib/recipes");
  const { photoReference, startEditorState } = await import(
    "@/lib/project-start"
  );
  const { createProject } = await import("@/server/project-repository");
  const plan = planProject({
    product,
    type: "launch",
    destinationIds: ["etsy", "instagram"],
    catalog: CATALOG,
  });
  return createProject(studio.as(studio.ana), {
    type: "launch",
    product,
    plan,
    editor: startEditorState({
      product,
      type: "launch",
      plan,
      master: photoReference(product),
    }),
  });
}

// The same plan with no product linked.
export async function productlessProject(
  studio: Studio,
  product: Product,
): Promise<string> {
  const { db } = await import("@/lib/db");
  const { planProject } = await import("@/domain/plan");
  const { CATALOG } = await import("@/lib/recipes");
  const plan = planProject({
    product,
    type: "launch",
    destinationIds: ["etsy", "instagram"],
    catalog: CATALOG,
  });
  const row = await db.project.create({
    data: {
      makerId: studio.makerId,
      name: "Setting test, no product",
      type: "launch",
      phase: "generation",
      plan: plan as unknown as object,
    },
    select: { id: true },
  });
  return row.id;
}

// A setting job written straight into the table, in its own batch.
export async function settingJob(
  studio: Studio,
  input: {
    mode: string;
    projectId: string;
    cardId: string;
    status: "queued" | "running" | "done" | "failed" | "canceled";
    attempt?: number;
    memberId?: string | null;
    marker?: Prisma.InputJsonValue | null;
    outputUrl?: string | null;
    actualMicros?: number | null;
    error?: string | null;
    callStarted?: boolean;
    finishedAt?: Date | null;
    request?: unknown;
  },
): Promise<{ jobId: string; batchId: string; token: string }> {
  const { db } = await import("@/lib/db");
  const token = `lease-${input.cardId}-${Math.random().toString(36).slice(2)}`;
  const batch = await db.generationBatch.create({
    data: {
      makerId: studio.makerId,
      projectId: input.projectId,
      mode: input.mode,
      count: 1,
      estimateMicros: 70_000,
      model: "openai gpt-image-2 medium 2K",
    },
    select: { id: true },
  });
  const finished =
    input.status === "done" ||
    input.status === "failed" ||
    input.status === "canceled";
  const job = await db.generationJob.create({
    data: {
      batchId: batch.id,
      makerId: studio.makerId,
      projectId: input.projectId,
      cardId: input.cardId,
      mode: input.mode,
      status: input.status,
      attempt: input.attempt ?? (input.status === "queued" ? 0 : 1),
      maxAttempts: 2,
      estimateMicros: 70_000,
      request: (input.request ?? settingRequest()) as object,
      memberId: input.memberId ?? null,
      ...(input.status === "running"
        ? { leaseToken: token, leaseUntil: new Date(Date.now() + 120_000) }
        : {}),
      ...(input.callStarted || input.status === "done"
        ? { callStartedAt: new Date() }
        : {}),
      ...(input.actualMicros != null
        ? { actualMicros: input.actualMicros }
        : {}),
      ...(input.outputUrl ? { outputUrl: input.outputUrl } : {}),
      ...(input.error ? { error: input.error } : {}),
      ...(input.marker ? { marker: input.marker } : {}),
      ...(finished
        ? { finishedAt: input.finishedAt ?? new Date(), startedAt: new Date() }
        : {}),
    },
    select: { id: true },
  });
  return { jobId: job.id, batchId: batch.id, token };
}

export async function closeSettingStudio(
  studio: Studio | undefined,
): Promise<void> {
  if (!studio) return;
  const { db } = await import("@/lib/db");
  const { closeStudio } = await import(
    "@/server/__tests__/fixtures/studio-keys"
  );
  await db.generationJob.deleteMany({ where: { makerId: studio.makerId } });
  await db.generationBatch.deleteMany({ where: { makerId: studio.makerId } });
  await db.project.deleteMany({ where: { makerId: studio.makerId } });
  await db.product.deleteMany({ where: { makerId: studio.makerId } });
  await closeStudio(studio);
}
