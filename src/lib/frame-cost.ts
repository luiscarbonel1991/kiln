import { fromMicros } from "@/domain/generation-cost";
import type { FrameCost } from "@/domain/project-cost";
import { plural } from "@/lib/plural";

// Cents, or a tenth of a cent for less than one (a text call is $0.004, not
// "$0.00").
export const money = (micros: number) =>
  `$${fromMicros(micros).toFixed(micros > 0 && micros < 10_000 ? 3 : 2)}`;

// "$0.19 · 2 takes · 1 setting": what a frame has cost, its re-rolls and its
// settings included; nothing before its first take or setting, nor in mock
// mode (nothing is paid there).
export function frameCostLine(
  frame: FrameCost | undefined,
  mode: "live" | "mock",
): string | undefined {
  if (mode !== "live" || !frame) return undefined;
  if (frame.takes === 0 && frame.settings === 0) return undefined;
  return [
    money(frame.spentMicros),
    frame.takes > 0 ? plural(frame.takes, "take") : null,
    frame.settings > 0 ? plural(frame.settings, "setting") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
