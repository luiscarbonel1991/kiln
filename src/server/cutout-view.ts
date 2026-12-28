import type { Prisma } from "@prisma/client";
import type { CutoutView } from "@/lib/cutout-words";
import { env } from "@/lib/env";
import { currentSegmenterId, cutoutMode } from "@/server/cutout/mode";
import { modelPresent, modelsDir } from "@/server/cutout/model-file";
import { type CutoutRow, cutoutOf } from "@/server/cutout-repository";
import type { MakerRef } from "@/server/maker-repository";
import { getProduct } from "@/server/product-repository";

// Whether this Kiln cuts photos out at all, with nothing read.
export const cutoutsOn = (): boolean =>
  cutoutMode() !== "off" && currentSegmenterId() !== null;

// The cut-out of a product's saved photo that counts: the row made by the
// segmenter this Kiln runs, or none (a replaced photo, or a mask another
// segmenter made, such as the mock run's stand-in once the model runs, reads
// as never cut out). null = cut-outs are off on this Kiln.
export async function currentCutout(
  maker: MakerRef,
  productId: string,
  photoUrl: string,
  client?: Prisma.TransactionClient,
): Promise<{ segmenter: string; row: CutoutRow | null } | null> {
  const segmenter = currentSegmenterId();
  if (!cutoutsOn() || segmenter === null) return null;
  const found = await cutoutOf(maker, productId, photoUrl, client);
  return { segmenter, row: found?.segmenter === segmenter ? found : null };
}

// Whether a cut-out can start with no download first: only the local model has
// a file to fetch. A size check, no hashing.
export const modelReady = async (): Promise<boolean> =>
  cutoutMode() !== "local" || modelPresent(modelsDir(env.KILN_MODELS_DIR));

// What the product's page and its poll are handed about the cut-out of the
// product's saved photo: the same for an owner and a member, and nothing of
// the row, the disk or the reader. null = no such product in this studio,
// or a product with no photo (no panel). Only currentCutout's row counts.
export async function productCutout(
  maker: MakerRef,
  productId: string,
): Promise<CutoutView | null> {
  const product = await getProduct(maker, productId);
  if (product?.source.kind !== "photo") return null;
  const photoUrl = product.source.assetUrl;

  const current = await currentCutout(maker, productId, photoUrl);
  if (!current) {
    return {
      photoUrl,
      state: "off",
      maskUrl: null,
      segmenter: "",
      reason: null,
      modelReady: false,
    };
  }

  const { segmenter, row } = current;
  return {
    photoUrl,
    state: row?.status ?? "none",
    maskUrl: row?.status === "done" ? row.maskUrl : null,
    segmenter,
    reason: row?.status === "failed" ? (row.error ?? "other") : null,
    modelReady: await modelReady(),
  };
}
