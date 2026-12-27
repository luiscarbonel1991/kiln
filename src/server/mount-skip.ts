import type { Realism } from "@/domain/plan";
import type { MountSkip } from "@/server/mount-task-repository";

// What the board says of a frame at the moment Kiln would lay the photo on a
// setting that asked for it.
export interface MountFacts {
  // Switched off, or no longer in the plan.
  off: boolean;
  realism: Realism | null;
  // The setting that asked, and the frame's latest finished one.
  settingJobId: string;
  latestSettingId: string | null;
  // The setting that asked was already mounted.
  mounted: boolean;
  // The take on show is approved or delivered.
  approved: boolean;
  cutoutDone: boolean;
  refusal: "size" | "angle" | "shape" | null;
  // A take of the frame is in the queue.
  busy: boolean;
}

// Why Kiln leaves the frame as it is, or null to go on: the maker changed
// something since the setting was bought, and that comes first.
export function mountSkip(facts: MountFacts): MountSkip | null {
  if (facts.off) return "off";
  if (facts.realism !== "composed") return "dial";
  if (facts.latestSettingId !== facts.settingJobId) return "newer";
  if (facts.mounted) return "mounted";
  if (facts.approved) return "approved";
  if (!facts.cutoutDone) return "cutout";
  if (facts.refusal) return "refused";
  return facts.busy ? "busy" : null;
}
