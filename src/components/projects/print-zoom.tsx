"use client";

import { useState } from "react";
import { Lightbox } from "@/components/studio/zoomable-image";
import { CornersOutIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

// Opens a frame's take large from the board, so a take can be checked in
// detail without leaving for the editor. A corner button rather than the print
// itself: a video's controls and a before/after toggle live on the print.
export function PrintZoom({
  src,
  type,
  mock,
  name,
  testId,
}: {
  src: string;
  type: "image" | "video";
  // A mock run made it.
  mock?: boolean;
  // The frame's name ("Etsy photo 2"), for the button and the view.
  name: string;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open ${name} large`}
        data-testid={testId}
        className={cn(
          "absolute flex size-9 items-center justify-center rounded-pill bg-card/90 text-foreground shadow-render transition-colors hover:bg-card hover:text-primary",
          // Clear of a scene's headline above, and of a video's own controls.
          type === "video" ? "top-3 left-3" : "right-3 bottom-3",
        )}
      >
        <CornersOutIcon className="size-3.5" />
      </button>
      {open ? (
        <Lightbox
          src={src}
          alt={name}
          type={type}
          mock={mock}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
