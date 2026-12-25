"use client";

import { MakingPrint } from "@/components/making-print";
import { ZoomableImage } from "@/components/studio/zoomable-image";
import {
  DownloadSimpleIcon,
  PlayIcon,
  WarningIcon,
} from "@/components/ui/icons";
import type { Card } from "@/domain/card";
import { mockWords } from "@/domain/mock-take";
import { isRenderableUrl } from "@/lib/asset-url";
import { assetFilename, downloadAsset } from "@/lib/download";
import { gradientForSeed } from "@/lib/gradient";
import type { Making } from "@/lib/making";

// The card's 178px render surface. Shows the real output (image or video, click to
// zoom) once it resolves to a storage URL; otherwise a deterministic gradient
// placeholder, either of them blurred while the next take is made, and the video
// affordance.
export function RenderCanvas({
  seed,
  status,
  type,
  direction,
  outputUrl,
  seconds,
  mock = false,
  making = "running",
  word = "Generating",
  testId,
}: {
  seed: number;
  status: Card["status"];
  type: Card["type"];
  direction: string;
  outputUrl?: string;
  // A video card's length.
  seconds?: number;
  // A mock run made the shown take.
  mock?: boolean;
  // While it renders: whether it still waits its turn, and its state in a word.
  making?: Making;
  word?: string;
  testId: string;
}) {
  const rendering = status === "rendering";
  const failed = status === "error";
  const showOutput =
    (status === "done" || rendering) && isRenderableUrl(outputUrl);
  return (
    // The zoom button fills the print, blurred and clipped with it: its focus
    // is drawn on the frame.
    <div className="relative h-[178px] overflow-hidden rounded-render shadow-render has-[.making-take_:focus-visible]:ring-2 has-[.making-take_:focus-visible]:ring-ring">
      <MakingPrint
        take={showOutput ? outputUrl : undefined}
        making={rendering ? making : null}
        word={word}
        wordClassName="top-2.5 bottom-auto left-2.5"
      >
        {showOutput && outputUrl ? (
          <ZoomableImage
            src={outputUrl}
            alt={direction}
            type={type}
            mock={mock}
            testId={`${testId}-zoom`}
          />
        ) : (
          <div
            className="size-full"
            style={{ backgroundImage: gradientForSeed(seed) }}
          />
        )}
      </MakingPrint>
      {showOutput && outputUrl && !rendering ? (
        <button
          type="button"
          onClick={() => {
            void downloadAsset(outputUrl, assetFilename(direction, type));
          }}
          aria-label="Download"
          data-testid={`${testId}-download`}
          className="absolute top-2.5 left-2.5 z-10 flex size-7 items-center justify-center rounded-pill bg-card/90 text-foreground shadow-render transition-colors hover:bg-card"
        >
          <DownloadSimpleIcon className="size-3.5" />
        </button>
      ) : null}
      {mock && showOutput && !rendering ? (
        <span
          data-testid={`${testId}-mock`}
          className="pointer-events-none absolute top-2.5 left-[46px] flex h-7 items-center rounded-pill bg-card/95 px-3 font-sans text-[0.75rem] font-semibold text-foreground shadow-render"
        >
          {mockWords(outputUrl ?? "").mark}
        </span>
      ) : null}
      {type === "video" ? (
        <span className="pointer-events-none absolute top-2.5 right-2.5 flex items-center rounded-pill bg-prov-recipe px-2 py-0.5 font-mono text-[0.625rem] text-primary-foreground">
          Video{seconds ? ` ${seconds}s` : ""}
        </span>
      ) : null}
      {type === "video" && !rendering && !showOutput && !failed ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex size-11 items-center justify-center rounded-pill bg-card/90 shadow-render">
            <PlayIcon weight="fill" className="size-[18px] text-foreground" />
          </span>
        </div>
      ) : null}
      {failed ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/70 px-4 text-center">
          <span className="flex items-center gap-1.5 font-mono text-[0.6875rem] text-fail">
            <WarningIcon className="size-3" /> generation failed
          </span>
          <span className="font-sans text-[0.625rem] text-on-surface-mid">
            Re-roll to retry
          </span>
        </div>
      ) : null}
      <span className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-pill bg-card/95 px-3 py-1 font-serif text-[0.9375rem] text-foreground shadow-[0_2px_8px_rgba(50,32,18,0.18)]">
        {direction}
      </span>
    </div>
  );
}
