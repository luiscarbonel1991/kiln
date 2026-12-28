"use client";

import Link from "next/link";
import { Popover } from "radix-ui";
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  lookAgainSettingAction,
  makeSettingAction,
} from "@/app/actions/frame-setting";
import { PriceRange } from "@/components/projects/price-range";
import { SlotMount } from "@/components/projects/slot-mount";
import { useSlotPanel } from "@/components/projects/slot-panel-state";
import { Button } from "@/components/ui/button";
import { toMicros } from "@/domain/generation-cost";
import { MOUNT_KEPT } from "@/lib/mount-words";
import {
  type FrameSettingView,
  SETTING_FOUND,
  SETTING_TITLE,
} from "@/lib/setting-words";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.7rem] leading-snug";

interface SettingProps {
  projectId: string;
  destinationId: string;
  slotKey: string;
  setting: FrameSettingView;
  // The product's page, with the way back to this frame.
  productHref: string;
  // The mount section's heading, for a panel opened on it.
  mountTitle?: RefObject<HTMLHeadingElement | null>;
}

// A frame set in a place offers its setting alone: the place with a blank
// magenta marker where the product goes, made once and never delivered. The
// button reads the setting's state; the panel opens beside it, as Tune's.
export function SlotSetting(props: SettingProps) {
  const { destinationId, slotKey, setting } = props;
  const panel = useSlotPanel();
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const mountTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const opened = panel?.settingOpen === true;
  // Opened from the panel's foot, its button may be scrolled away.
  useEffect(() => {
    if (opened) trigger.current?.scrollIntoView({ block: "nearest" });
  }, [opened]);
  // Opened from the foot, or with a new setting waiting on an approved frame,
  // it starts at the mount's controls, which on a phone are below its fold;
  // else at the top.
  const toMount = (event: Event) => {
    opener.current = panel?.settingFrom ?? null;
    const title = mountTitle.current;
    const waits = setting.mount?.lines.includes(MOUNT_KEPT);
    if (!title || !(opener.current || waits)) return;
    event.preventDefault();
    title.focus({ preventScroll: true });
    // Its height, and so its scroll, is known once it is placed.
    requestAnimationFrame(() => {
      const box = content.current;
      if (!box) return;
      const above =
        title.getBoundingClientRect().top - box.getBoundingClientRect().top;
      box.scrollTop += above - 16;
    });
  };
  // The focus goes back to the button that opened it, unless it is already
  // somewhere else on the page.
  const back = (event: Event) => {
    const from = opener.current;
    opener.current = null;
    const at = document.activeElement;
    if (!from?.isConnected || (at && at !== document.body)) return;
    event.preventDefault();
    from.focus();
  };
  return (
    <Popover.Root
      {...(panel
        ? {
            open: opened,
            onOpenChange: (open: boolean) => panel.openSetting(open),
          }
        : {})}
    >
      <Popover.Trigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          data-testid={`setting-${destinationId}-${slotKey}-open`}
          aria-label={`${SETTING_TITLE}: ${setting.button}`}
        >
          {setting.button}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={content}
          onOpenAutoFocus={toMount}
          onCloseAutoFocus={back}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={16}
          className="z-50 flex max-h-[min(36rem,var(--radix-popover-content-available-height))] w-[23rem] max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-y-auto rounded-card bg-card p-4 shadow-card ring-1 ring-border"
        >
          <SettingPanel {...props} mountTitle={mountTitle} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// The thumbnail's box at the picture's own aspect, no taller than its cap
// so on a short screen it gives way before the words and the button: its
// width is the panel's or the height cap times the aspect, whichever is
// less, and its height follows from the aspect. Capping the height directly
// would let the width cap break the aspect on a wide frame, and the outline
// would leave the marker.
const SETTING_CAP = "min(17.5rem, 32vh)";
// The mounted take is smaller, so on a phone the mount's steps show with it.
const TAKE_CAP = "min(11rem, 22vh)";
function thumbnailBox(
  width: number,
  height: number,
  cap: string,
): CSSProperties {
  return {
    aspectRatio: `${width} / ${height}`,
    width: `min(100%, calc(${cap} * ${width} / ${height}))`,
  };
}

// What the panel shows: its words, the setting with its marker outlined (or,
// once mounted, the frame's take), the priced button and, when the marker
// was not looked at, a free second look.
export function SettingPanel({
  projectId,
  destinationId,
  slotKey,
  setting,
  productHref,
  mountTitle,
}: SettingProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Which action is on its way, for the button's words while it waits.
  const [doing, setDoing] = useState<"make" | "look" | null>(null);
  // Focus lands here once the setting is queued: the button it was on is
  // replaced as the board refreshes.
  const statusRef = useRef<HTMLDivElement>(null);
  const id = `setting-${destinationId}-${slotKey}`;
  const frame = { projectId, destinationId, slotKey };
  const make = () => {
    const price = setting.price;
    if (!price) return;
    setDoing("make");
    startTransition(async () => {
      const result = await makeSettingAction({
        ...frame,
        // The price on the button: the queue refuses if its own is higher.
        shownMaxMicros: toMicros(price.max),
        // And whether the frame is still as it was shown.
        mounts: setting.mounts,
        ended: setting.ended,
      });
      setDoing(null);
      if ("error" in result) {
        setError(result.error);
        return;
      }
      setError(null);
      statusRef.current?.focus();
    });
  };
  const lookAgain = () => {
    setDoing("look");
    startTransition(async () => {
      const result = await lookAgainSettingAction(frame);
      setDoing(null);
      setError("error" in result ? result.error : null);
    });
  };
  const busy = pending || doing !== null;
  // The intro first; the note that a new setting replaces this one sits by
  // the button. Once mounted, the mount section says so, and the marker's
  // finding is not said again.
  const [intro, ...rest] = setting.lines;
  const mounted = setting.mount?.state === "mounted";
  const body = (setting.replaces ? rest.slice(0, -1) : rest).filter(
    (line) => !(mounted && line === SETTING_FOUND),
  );
  const replaces = setting.replaces ? rest.at(-1) : null;
  const refused =
    setting.state === "failed" ||
    (setting.state === "none" && setting.make === null);
  const ahead = setting.ahead?.filter((line) => !setting.lines.includes(line));
  // The mount's own button leads while it offers one, or its steps.
  const mountLeads = Boolean(setting.mount?.start || setting.mount?.steps);
  // Once mounted, the frame's take stands in for the setting, unoutlined:
  // the steps are judged on it, and on a phone the popover covers the board.
  const take =
    setting.mount?.state === "mounted" ? (setting.mountedTake ?? null) : null;
  const image = take ?? setting.image;
  const sized = image !== null && image.width > 0 && image.height > 0;
  return (
    <>
      <h3 className="font-serif text-[1.05rem] text-foreground">
        {SETTING_TITLE}
      </h3>
      {/* The intro, the size line and the state's sentences read as one
          block. The sentences sit in a live region that is in the page from
          the start, empty until there is one, then filled as the board
          refreshes (queued, making, found), so each is announced. */}
      <div className="flex flex-col gap-1.5">
        <p className={cn(NOTE, "text-on-surface-mid")}>{intro}</p>
        {setting.sizeLine ? (
          <p className="font-mono text-[0.625rem] text-on-surface-mid">
            {setting.sizeLine}
          </p>
        ) : null}
        <div
          ref={statusRef}
          tabIndex={-1}
          aria-live="polite"
          data-testid={`${id}-status`}
          className="flex flex-col gap-1 outline-none"
        >
          {body.map((line) => (
            <p
              key={line}
              className={cn(
                NOTE,
                refused && !setting.ahead?.includes(line)
                  ? "text-fail"
                  : "text-foreground",
                "[overflow-wrap:anywhere]",
              )}
            >
              {line}
            </p>
          ))}
        </div>
        {setting.providers ? (
          // The owner's way out of a blocked provider: where its key goes.
          <Button
            asChild
            variant="outline"
            size="xs"
            className="self-start"
            data-testid={`${id}-providers`}
          >
            <Link href={setting.providers}>Open Settings → Providers</Link>
          </Button>
        ) : null}
      </div>
      {image ? (
        <a
          href={image.url}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`${id}-image`}
          aria-label={
            take
              ? "Open your product on the setting full size"
              : "Open the setting full size"
          }
          // shrink-0: a flex child of the scrolling popover would otherwise be
          // squeezed below its aspect, and the setting read as squashed.
          className={cn(
            "relative mx-auto block shrink-0 overflow-hidden rounded-render shadow-render ring-1 ring-border-soft",
            !sized && "w-full max-w-[14rem]",
          )}
          style={
            sized
              ? thumbnailBox(
                  image.width,
                  image.height,
                  take ? TAKE_CAP : SETTING_CAP,
                )
              : {}
          }
        >
          {/* biome-ignore lint/performance/noImgElement: durable storage URL, not using next/image in this studio */}
          <img
            src={image.url}
            alt={
              take
                ? "Your product on the setting"
                : "The setting, with its marker where the product goes"
            }
            className={cn(
              "block w-full",
              sized ? "absolute inset-0 h-full object-cover" : "h-auto",
            )}
          />
          {setting.outline && sized && !take ? (
            <svg
              viewBox={`0 0 ${image.width} ${image.height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              <polygon
                points={[
                  setting.outline.tl,
                  setting.outline.tr,
                  setting.outline.br,
                  setting.outline.bl,
                ]
                  .map(([x, y]) => `${x},${y}`)
                  .join(" ")}
                fill="none"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                className="stroke-prov-recipe"
              />
            </svg>
          ) : null}
        </a>
      ) : null}
      {take ? (
        <p
          data-testid={`${id}-caption`}
          className="text-center font-serif text-[0.8rem] text-on-surface-mid"
        >
          Your product on the setting
        </p>
      ) : null}
      {setting.foundLine ? (
        <p
          data-testid={`${id}-found`}
          className="font-mono text-[0.625rem] text-on-surface-mid"
        >
          {setting.foundLine}
        </p>
      ) : null}
      {setting.lookAgain ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid={`${id}-look-again`}
          disabled={busy}
          onClick={lookAgain}
          className="self-start"
        >
          {doing === "look" ? "Looking…" : "Look again"}
        </Button>
      ) : null}
      {setting.state === "found" && setting.mount ? (
        <SlotMount
          projectId={projectId}
          destinationId={destinationId}
          slotKey={slotKey}
          mount={setting.mount}
          titleRef={mountTitle}
        />
      ) : null}
      {setting.make && setting.price && !setting.held ? (
        <div className="flex flex-col gap-2 border-border-soft border-t pt-3">
          {ahead?.map((line) => (
            <p key={line} className={cn(NOTE, "text-prov-brand")}>
              {line}
            </p>
          ))}
          <div className="flex items-center justify-end gap-3">
            {replaces ? (
              <span className={cn(NOTE, "mr-auto text-on-surface-mid")}>
                {replaces}
              </span>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant={mountLeads ? "outline" : "default"}
              data-testid={`${id}-make`}
              disabled={busy}
              onClick={make}
            >
              {doing === "make" ? (
                "Queuing…"
              ) : (
                <>
                  {setting.make}
                  <PriceRange
                    price={setting.price}
                    className="text-[0.625rem]"
                  />
                </>
              )}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        {/* Where the paid button was, why it is not. */}
        <div
          aria-live="polite"
          data-testid={`${id}-held`}
          className="flex flex-col gap-1"
        >
          {setting.held?.lines.map((line) => (
            <p
              key={line}
              className={cn(
                NOTE,
                setting.held?.failed ? "text-fail" : "text-foreground",
                "[overflow-wrap:anywhere]",
              )}
            >
              {line}
            </p>
          ))}
        </div>
        {setting.held?.way ? (
          <Button
            asChild
            variant="outline"
            size="xs"
            className="self-start"
            data-testid={`${id}-product`}
          >
            <Link
              href={`${productHref}${setting.held.way === "cutout" ? "#cutout" : ""}`}
            >
              Open the product
            </Link>
          </Button>
        ) : null}
        <p
          role="alert"
          data-testid={`${id}-alert`}
          className="font-mono text-[0.6rem] text-fail [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      </div>
    </>
  );
}
