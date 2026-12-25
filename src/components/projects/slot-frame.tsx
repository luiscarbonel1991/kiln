import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { PrintZoom } from "@/components/projects/print-zoom";
import { SlotStateBadge } from "@/components/projects/slot-state-badge";
import { WaxCross, WaxTick } from "@/components/site/wax";
import type { SlotView } from "@/domain/plan";
import { cn } from "@/lib/utils";
import "@/components/site/parts.css";

const css = (aspect?: string) => (aspect ?? "1:1").replace(":", " / ");

// A destination's frames as a wrapping grid: the whole deliverable visible at
// once, no sideways scrolling. Each frame keeps its own height, its print at
// the top: one frame's caption growing (a picker, a tune panel) leaves its
// neighbours as they were.
export function SlotGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-2 items-start gap-x-4 gap-y-8 sm:grid-cols-[repeat(auto-fill,minmax(170px,1fr))] sm:gap-x-5">
      {children}
    </div>
  );
}

// A frame's print on paper at the slot's real aspect: marked in wax with what
// Kiln's check read of its take (a tick, or a cross), opened large from its
// corner when it shows a take. One switched off is faded.
export function FramePrint({
  aspect,
  off = false,
  check,
  zoom,
  name,
  testId,
  className,
  style,
  children,
}: {
  aspect?: string;
  off?: boolean;
  check?: "passed" | "failed" | null;
  // The take the print shows, when it has one, to open large.
  zoom?: { src: string; type: "image" | "video"; mock?: boolean };
  // The frame's name ("Etsy photo 2"), for the large view.
  name: string;
  testId?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative rounded-print bg-card p-1.5 shadow-render transition-opacity",
        off && "opacity-35 grayscale",
        className,
      )}
      style={style}
    >
      <div
        className="overflow-hidden bg-surface-soft"
        style={{ aspectRatio: css(aspect) }}
      >
        {children}
      </div>
      {zoom ? (
        <PrintZoom
          src={zoom.src}
          type={zoom.type}
          mock={zoom.mock}
          name={name}
          testId={`${testId ?? "frame"}-zoom-open`}
        />
      ) : null}
      {check === "passed" ? (
        <WaxTick className="wax-corner" />
      ) : check === "failed" ? (
        <WaxCross className="wax-corner wax-fail" />
      ) : null}
    </div>
  );
}

// The chosen frame, as large as the room allows: as wide as the column, or as
// tall as it, whichever its aspect meets first (6px of paper on each side).
export function StagePrint({
  aspect,
  ...print
}: Omit<ComponentProps<typeof FramePrint>, "className" | "style">) {
  const [w, h] = (aspect ?? "1:1").split(":").map(Number);
  return (
    <div className="@container flex min-h-0 min-w-0 items-center justify-center [--stage:58svh] studio:h-full studio:[--stage:100cqh] studio:[container-type:size]">
      <FramePrint
        {...print}
        aspect={aspect}
        style={{
          width: `min(100cqw, calc((var(--stage) - 12px) * ${w} / ${h} + 12px))`,
        }}
      />
    </div>
  );
}

// A frame in the strip: small enough to see the whole deliverable in its
// order, at one height whatever its aspect.
export function StripPrint({
  aspect,
  off = false,
  mock = false,
  children,
}: {
  aspect?: string;
  off?: boolean;
  // A mock run made what it shows.
  mock?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none relative block h-[4.75rem] rounded-print bg-card p-[3px] shadow-render studio:h-[5.5rem]",
        "group-aria-[current=true]/frame:outline-2 group-aria-[current=true]/frame:outline-primary group-aria-[current=true]/frame:outline-offset-2 group-focus-visible/frame:ring-2 group-focus-visible/frame:ring-ring",
      )}
    >
      <span
        className={cn(
          "block h-full overflow-hidden bg-surface-soft",
          off && "opacity-40 grayscale",
        )}
        style={{ aspectRatio: css(aspect) }}
      >
        {children}
      </span>
      {mock ? (
        <span
          data-testid="strip-mock"
          className="absolute bottom-[5px] left-[5px] rounded-badge bg-card/90 px-1 font-mono text-[0.594rem] leading-[1.6] text-foreground"
        >
          Mock
        </span>
      ) : null}
    </span>
  );
}

// A frame of a plan in its grid: its print, the position label ("Etsy photo
// 1"), the slot's job as a serif caption, and its state. A slot switched off
// stays in place, faded, so the maker can switch it back on.
export function SlotFrame({
  position,
  label,
  purpose,
  aspect,
  view,
  children,
  actions,
  mark,
  testId,
}: {
  position: string;
  label: string;
  purpose: string;
  aspect?: string;
  view: SlotView;
  children: ReactNode;
  actions?: ReactNode;
  // A note on what the frame shows ("same scene as…"), under its state.
  mark?: string;
  // The frame's own id, so its controls can be found inside it; its state is
  // data-state.
  testId?: string;
}) {
  return (
    <figure
      data-testid={testId}
      data-state={view.state}
      className="flex min-w-0 flex-col gap-y-2"
    >
      <FramePrint
        aspect={aspect}
        off={view.state === "off"}
        name={position}
        testId={testId}
      >
        {children}
      </FramePrint>
      <figcaption className="flex flex-col gap-1 px-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[0.625rem] text-on-surface-dim">
            {position}
          </span>
          <SlotStateBadge view={view} />
        </div>
        {mark ? (
          <span className="font-mono text-[0.59rem] text-prov-brand">
            {mark}
          </span>
        ) : null}
        <span
          className="font-serif text-[0.95rem] leading-tight text-foreground"
          style={{ fontVariationSettings: "'opsz' 40" }}
        >
          {label}
        </span>
        <span className="font-sans text-[0.72rem] leading-snug text-on-surface-mid">
          {purpose}
        </span>
        {actions ? <div className="pt-1">{actions}</div> : null}
      </figcaption>
    </figure>
  );
}

// "Etsy photo 3" on a sale destination, "Slide 3" on a content one; the
// number counts only the slots switched on (`index` null = off).
export function slotPosition(
  destination: { name: string; kind: "sale" | "content" },
  index: number | null,
): string {
  if (index === null) {
    return destination.kind === "sale"
      ? `${destination.name} · off`
      : "Slide · off";
  }
  return destination.kind === "sale"
    ? `${destination.name} photo ${index + 1}`
    : `Slide ${index + 1}`;
}

// A frame's position on the board and the plan: a video and a standalone
// frame (a story, a single post) are named by what they are and take no
// number; every other frame by its place among those switched on.
export function framePosition(
  destination: { name: string; kind: "sale" | "content" },
  slot: { fill: string; standalone?: boolean; label: string },
  index: number | null,
  off: boolean,
): string {
  if (slot.fill === "video") return `${destination.name} video`;
  if (slot.standalone) {
    return `${destination.name} ${slot.label.toLowerCase()}${off ? " · off" : ""}`;
  }
  return slotPosition(destination, index);
}

// The slots that take no number: off, a video, a frame posted on its own.
export function unnumbered(slot: {
  fill: string;
  standalone?: boolean;
}): boolean {
  return slot.fill === "video" || slot.standalone === true;
}

// Each slot's place among the slots switched on (null when off).
export function onIndexes(off: boolean[]): (number | null)[] {
  let next = 0;
  return off.map((isOff) => (isOff ? null : next++));
}
