import type { CutoutView } from "@/lib/cutout-words";
import { env } from "@/lib/env";
import { currentSegmenterId, cutoutMode } from "@/server/cutout/mode";
import { modelPresent, modelsDir } from "@/server/cutout/model-file";
import { cutoutOf } from "@/server/cutout-repository";
import type { MakerRef } from "@/server/maker-repository";
import { getProduct } from "@/server/product-repository";

// What the product's page and its poll are handed about the cut-out of the
// product's saved photo: the same for an owner and a member, and nothing of
// the row, the disk or the reader. null = no such product in this studio,
// or a product with no photo (no panel).
//
// Only a row of the saved photo, made by the segmenter this Kiln runs,
// counts. A replaced photo, or a mask made by another segmenter (the mock
// run's stand-in, once the model runs), reads as never cut out.
export async function productCutout(
  maker: MakerRef,
  productId: string,
): Promise<CutoutView | null> {
  const product = await getProduct(maker, productId);
  if (product?.source.kind !== "photo") return null;
  const photoUrl = product.source.assetUrl;

  const mode = cutoutMode();
  const segmenter = currentSegmenterId();
  if (mode === "off" || segmenter === null) {
    return {
      photoUrl,
      state: "off",
      maskUrl: null,
      segmenter: "",
      reason: null,
      modelReady: false,
    };
  }

  const found = await cutoutOf(maker, productId, photoUrl);
  const row = found?.segmenter === segmenter ? found : null;
  return {
    photoUrl,
    state: row?.status ?? "none",
    maskUrl: row?.status === "done" ? row.maskUrl : null,
    segmenter,
    reason: row?.status === "failed" ? (row.error ?? "other") : null,
    // Only the local model has a file to fetch; a size check, no hashing.
    modelReady:
      mode === "local"
        ? await modelPresent(modelsDir(env.KILN_MODELS_DIR))
        : true,
  };
}
