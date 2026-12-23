import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// A choice beside its name, as every control of a frame reads: "Camera", then
// what it is set to. Notes about the choice go under it.
export function ControlRow({
  label,
  note,
  top = false,
  children,
}: {
  label: string;
  note?: ReactNode;
  // The name at the top, for a control of several lines.
  top?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-[5.25rem_minmax(0,1fr)] gap-x-3 gap-y-1",
        top ? "items-start" : "items-center",
      )}
    >
      <span
        className={cn(
          "font-sans text-[0.8rem] text-on-surface-mid",
          top && "pt-1.5",
        )}
      >
        {label}
      </span>
      <div className="min-w-0">{children}</div>
      {note ? (
        <div className="col-start-2 font-sans text-[0.72rem] leading-snug text-on-surface-mid">
          {note}
        </div>
      ) : null}
    </div>
  );
}
