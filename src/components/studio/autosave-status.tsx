"use client";

import { Spinner } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import type { PersistenceStatus } from "@/store/use-project-persistence";

const LABEL: Record<PersistenceStatus, string> = {
  idle: "Autosave on",
  restoring: "Restoring…",
  saving: "Saving…",
  saved: "Saved",
};

// Reusable autosave indicator for the header (Pillar C).
export function AutosaveStatus({ status }: { status: PersistenceStatus }) {
  const spinning = status === "saving" || status === "restoring";
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 font-sans text-xs",
        status === "saved" ? "text-prov-recipe" : "text-on-surface-mid",
      )}
    >
      {spinning ? <Spinner className="size-3" /> : null}
      {LABEL[status]}
    </span>
  );
}
