// Why a cut-out failed, as the code its row keeps. The words a person reads
// are made from the code (cutout-words.ts); the raw error stays in the
// server's log.
export const CUTOUT_REASONS = [
  "model-unreachable",
  "model-mismatch",
  "photo",
  "timeout",
  "runtime",
  "stopped",
  "memory",
  "crashed",
  "other",
] as const;

export type CutoutReason = (typeof CUTOUT_REASONS)[number];
