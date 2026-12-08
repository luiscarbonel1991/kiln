import { env } from "@/lib/env";
import { providerMode } from "@/providers/mode";

// Which segmenter this Kiln runs: the model on this machine ("local"), a
// stand-in mask ("fake") or none ("off"). KILN_CUTOUT when set; else the
// stand-in on mock providers, so a mock run never fetches the model.
export type CutoutMode = "local" | "fake" | "off";

// What a row records as its segmenter. The cut-out queue is claimed by it,
// so a mock server and a live one on one database never run each other's
// rows, and a mask made by one is made again by the other.
export const SEGMENTER_IDS = {
  local: "birefnet-lite@de15b22",
  fake: "fake",
} as const;

export function cutoutModeOf(
  value: CutoutMode | undefined,
  providers: "live" | "mock",
): CutoutMode {
  return value ?? (providers === "mock" ? "fake" : "local");
}

export function cutoutMode(): CutoutMode {
  return cutoutModeOf(env.KILN_CUTOUT, providerMode());
}

export function currentSegmenterId(): string | null {
  const mode = cutoutMode();
  return mode === "off" ? null : SEGMENTER_IDS[mode];
}
