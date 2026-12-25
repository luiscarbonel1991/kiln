"use client";

import Link from "next/link";
import { Tabs } from "radix-ui";
import {
  createContext,
  type MouseEventHandler,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { CaretLeftIcon, CaretRightIcon } from "@/components/ui/icons";
import type { StudioPlace, StudioTabKey } from "@/lib/studio-place";
import { cn } from "@/lib/utils";

type Tone = "plain" | "ready" | "act" | "fail";

export interface StudioFrame {
  key: string;
  // "Etsy photo 2", and its short form in the strip ("Photo 2").
  position: string;
  short: string;
  label: string;
  // Its state in a word, and whether it asks something of the maker.
  state: string;
  // What is said aloud of it: its state, or what became of its last try.
  said: string;
  tone: Tone;
  thumb: ReactNode;
  print: ReactNode;
  panel: ReactNode;
}

export interface StudioTab {
  key: Exclude<StudioTabKey, "frames">;
  label: string;
  state: string | null;
  tone: Tone;
  panel: ReactNode;
}

export interface StudioDestination {
  id: string;
  name: string;
  // "6 of 8": the frames ready to export.
  ready: string;
  // What it asks of the maker ("2 to review"), marked while another is shown.
  asks: string | null;
  framesState: string;
  framesTone: Tone;
  frames: StudioFrame[];
  tabs: StudioTab[];
  // What this destination can be sent to: its draft, its export.
  actions: ReactNode;
  // After the strip's last frame: what can be added, what was left out.
  more: ReactNode;
  link: ReactNode;
}

const TONE: Record<Tone, string> = {
  plain: "text-on-surface-mid",
  ready: "text-prov-recipe",
  act: "font-semibold text-primary",
  fail: "font-semibold text-fail",
};

// Where an arrow key already means something else.
const TAKES_ARROWS =
  "input, textarea, select, video, summary, [contenteditable], [role=combobox], [role=listbox], [role=tablist], [role=dialog], [role=menu], aside";

// For what sits inside the studio: opening another frame, and the frame on
// show as the address names it.
const Studio = createContext<{
  open: (destination: string, frame: string) => void;
  here: string;
}>({ open: () => {}, here: "" });

// The product's own page, which comes back to the frame it was opened from.
export function EditProduct({
  projectId,
  productId,
  className,
}: {
  projectId: string;
  productId: string;
  className?: string;
}) {
  const { here } = useContext(Studio);
  return (
    <Link
      href={`/products/${productId}?back=${encodeURIComponent(`/projects/${projectId}${here}`)}`}
      data-testid="board-edit-product"
      className={className}
    >
      Edit product
    </Link>
  );
}

// Opens another frame from inside a panel: the scene a frame waits for.
export function GoToFrame({
  destinationId,
  slotKey,
  testId,
  className,
  onClick,
  children,
}: {
  destinationId: string;
  slotKey: string;
  testId: string;
  className?: string;
  // What holds it does more on the same press (PanelClose).
  onClick?: MouseEventHandler<HTMLButtonElement>;
  children: ReactNode;
}) {
  const { open } = useContext(Studio);
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={(event) => {
        open(destinationId, slotKey);
        onClick?.(event);
      }}
      className={className}
    >
      {children}
    </button>
  );
}

// The project page as a studio: one destination at a time, its parts behind
// tabs that say how each stands, and on Frames one frame large with its
// controls beside it and the whole deliverable in a strip. Everything stays
// mounted and only shows or hides, so a half-written listing or an open error
// is there when the maker comes back. Where they are goes in the address.
export function ProjectStudio({
  title,
  product,
  banner,
  destinations,
  generate,
  initial,
  chatOpen,
}: {
  title: ReactNode;
  product: ReactNode;
  banner: ReactNode;
  destinations: StudioDestination[];
  generate: ReactNode;
  initial: StudioPlace;
  // Its links drop the place from the address: it is written again.
  chatOpen: boolean;
}) {
  const [destinationId, setDestinationId] = useState(initial.destination);
  const [tab, setTab] = useState<StudioTabKey>(initial.tab);
  // Each destination opens on the first frame that asks for a decision, and
  // stays where the maker leaves it: approving one does not move them on.
  const [chosen, setChosen] = useState<Record<string, string | undefined>>(() =>
    Object.fromEntries(
      destinations.map((d) => [
        d.id,
        (d.id === initial.destination && initial.frame) ||
          (d.frames.find((f) => f.tone === "act") ?? d.frames[0])?.key,
      ]),
    ),
  );
  const moved = useRef(false);
  // Counts the times a control inside a panel opened a frame.
  const [followed, setFollowed] = useState(0);

  const destination =
    destinations.find((d) => d.id === destinationId) ?? destinations[0];
  const frameOf = (d: StudioDestination) =>
    d.frames.find((f) => f.key === chosen[d.id]) ?? d.frames[0];
  const frame = destination ? frameOf(destination) : undefined;
  const shownTab =
    tab === "frames" || destination?.tabs.some((t) => t.key === tab)
      ? tab
      : "frames";

  const show = (to: string, key: string) => {
    moved.current = true;
    setDestinationId(to);
    setChosen((c) => ({ ...c, [to]: key }));
  };
  const open = (to: string, key: string) => {
    setTab("frames");
    setFollowed((n) => n + 1);
    show(to, key);
  };
  const step = (by: 1 | -1) => {
    if (!destination || !frame) return;
    const { frames } = destination;
    const at = frames.indexOf(frame);
    show(destination.id, frames[(at + by + frames.length) % frames.length].key);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  // biome-ignore lint/correctness/useExhaustiveDependencies: chatOpen re-runs it, since the chat's links leave the place out
  useEffect(() => {
    if (!moved.current || !destination) return;
    const url = new URL(window.location.href);
    url.searchParams.set("destination", destination.id);
    url.searchParams.set("tab", shownTab);
    if (frame) url.searchParams.set("frame", frame.key);
    window.history.replaceState(null, "", url);
  }, [destination?.id, shownTab, frame?.key, chatOpen]);

  // The control that was pressed is hidden with its panel: the focus goes to
  // the new one's name, and where the page scrolls its print comes into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a panel's control opens a frame
  useEffect(() => {
    if (followed === 0 || !destination || !frame) return;
    const id = `${destination.id}-${frame.key}`;
    document
      .querySelector<HTMLElement>(`[data-panel="${id}"] h2`)
      ?.focus({ preventScroll: true });
    document
      .querySelector(`[data-testid="print-${id}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [followed]);

  useEffect(() => {
    if (shownTab !== "frames") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest(TAKES_ARROWS)) return;
      if (document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      stepRef.current(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shownTab]);

  if (!destination) return null;
  const value = `${destination.id}/${shownTab}`;
  return (
    <Studio.Provider
      value={{
        open,
        here: frame ? `?destination=${destination.id}&frame=${frame.key}` : "",
      }}
    >
      <Tabs.Root
        value={value}
        onValueChange={(next) => {
          moved.current = true;
          setTab(next.slice(next.indexOf("/") + 1) as StudioTabKey);
        }}
        activationMode="manual"
        className={cn(
          "flex min-h-[calc(100svh-var(--projects-header))] w-full flex-col studio:grid studio:grid-cols-[minmax(0,1fr)_auto]",
          shownTab === "frames"
            ? "studio:h-[calc(100dvh-var(--projects-header))] studio:min-h-0 studio:grid-rows-[auto_auto_auto_minmax(32rem,1fr)]"
            : "studio:grid-rows-[auto_auto_auto_1fr]",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-4 pb-3 sm:px-8 studio:pr-0 xl:studio:flex-nowrap">
          {title}
          {product}
        </div>

        {/* One set of actions: beside the title on a wide screen, held at the
          bottom of a narrow one, where a thumb reaches it. */}
        <div className="sticky bottom-0 z-30 order-last mt-auto flex items-center gap-2 border-border border-t bg-card/95 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md empty:hidden sm:px-8 studio:static studio:order-none studio:mt-0 studio:justify-end studio:border-0 studio:bg-transparent studio:pt-4 studio:pb-3 studio:backdrop-blur-none">
          {destinations.map((d) => (
            <div
              key={d.id}
              hidden={d.id !== destination.id}
              className="flex flex-auto items-center gap-2 studio:flex-none"
            >
              {d.actions}
            </div>
          ))}
          {generate}
        </div>

        {banner ? (
          <div className="flex flex-col gap-3 px-5 pb-3 sm:px-8 studio:col-span-2 studio:row-start-2">
            {banner}
          </div>
        ) : null}

        <div
          className={cn(
            "sticky top-0 z-20 flex flex-col border-border border-b bg-background/95 backdrop-blur-md studio:static studio:col-span-2 studio:row-start-3 studio:flex-row studio:items-stretch studio:gap-7 studio:bg-transparent studio:px-8 studio:backdrop-blur-none",
            // The header is pinned beside the chat: this stops under it.
            chatOpen && "lg:top-(--projects-header)",
          )}
        >
          {destinations.length > 1 ? (
            <fieldset className="m-0 flex min-w-0 gap-1 overflow-x-auto border-0 px-5 py-1.5 [scrollbar-width:none] sm:px-8 studio:flex-none studio:px-0">
              <legend className="sr-only">Destination</legend>
              {destinations.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  aria-pressed={d.id === destination.id}
                  data-testid={`studio-destination-${d.id}`}
                  onClick={() => {
                    moved.current = true;
                    setDestinationId(d.id);
                  }}
                  className={cn(
                    "relative shrink-0 grow whitespace-nowrap rounded-pill px-3.5 py-1.5 font-sans text-[0.875rem] font-semibold transition-colors studio:grow-0",
                    d.id === destination.id
                      ? "bg-foreground text-card"
                      : "text-on-surface-mid hover:text-foreground",
                  )}
                >
                  {d.name}
                  <span className="ml-1.5 font-mono text-[0.68rem] font-normal">
                    {d.ready}
                  </span>
                  {d.asks && d.id !== destination.id ? (
                    <span
                      title={d.asks}
                      className="ml-1.5 inline-block size-2 rounded-full bg-primary align-middle"
                    >
                      <span className="sr-only">, {d.asks}</span>
                    </span>
                  ) : null}
                </button>
              ))}
            </fieldset>
          ) : null}
          <Tabs.List
            aria-label={destination.name}
            className={cn(
              "flex gap-6 overflow-x-auto px-5 [scrollbar-width:none] sm:px-8 studio:px-0",
              destinations.length > 1 &&
                "studio:border-border studio:border-l studio:pl-7",
            )}
          >
            <TabTrigger
              value={`${destination.id}/frames`}
              testId="studio-tab-frames"
              label="Frames"
              state={destination.framesState}
              tone={destination.framesTone}
            />
            {destination.tabs.map((t) => (
              <TabTrigger
                key={t.key}
                value={`${destination.id}/${t.key}`}
                testId={`studio-tab-${t.key}`}
                label={t.label}
                state={t.state}
                tone={t.tone}
              />
            ))}
          </Tabs.List>
          <div className="ml-auto hidden items-center studio:flex">
            {destination.link}
          </div>
        </div>

        {destinations.map((d) => {
          const current = frameOf(d);
          return (
            <Tabs.Content
              key={`${d.id}/frames`}
              value={`${d.id}/frames`}
              forceMount
              hidden={value !== `${d.id}/frames`}
              tabIndex={-1}
              className="flex min-w-0 flex-col gap-5 px-5 pt-3 pb-6 outline-none sm:px-8 studio:col-span-2 studio:row-start-4 studio:grid studio:min-h-0 studio:grid-cols-[minmax(0,1fr)_23.25rem] studio:grid-rows-[minmax(0,1fr)_auto] studio:gap-x-8 studio:gap-y-3 studio:pt-5 studio:pb-4"
            >
              <Strip
                frames={d.frames}
                current={current?.key}
                id={d.id}
                name={d.name}
                onShow={(key) => show(d.id, key)}
                more={d.more}
              />
              <div className="flex min-h-0 min-w-0 items-center gap-4 studio:col-start-1 studio:row-start-1">
                <StepButton
                  label="Previous frame"
                  testId={`studio-previous-${d.id}`}
                  onClick={() => step(-1)}
                >
                  <CaretLeftIcon />
                </StepButton>
                <div className="min-h-0 min-w-0 flex-1 studio:h-full">
                  {d.frames.map((f) => (
                    <div
                      key={f.key}
                      hidden={f.key !== current?.key}
                      data-testid={`print-${d.id}-${f.key}`}
                      className="scroll-mt-44 studio:h-full"
                    >
                      {f.print}
                    </div>
                  ))}
                </div>
                <StepButton
                  label="Next frame"
                  testId={`studio-next-${d.id}`}
                  onClick={() => step(1)}
                >
                  <CaretRightIcon />
                </StepButton>
              </div>
              <div className="min-h-0 min-w-0 studio:col-start-2 studio:row-span-2 studio:row-start-1">
                {d.frames.map((f) => (
                  <div
                    key={f.key}
                    hidden={f.key !== current?.key}
                    data-panel={`${d.id}-${f.key}`}
                    className="studio:h-full"
                  >
                    {f.panel}
                  </div>
                ))}
              </div>
            </Tabs.Content>
          );
        })}
        {destinations.flatMap((d) =>
          d.tabs.map((t) => (
            <Tabs.Content
              key={`${d.id}/${t.key}`}
              value={`${d.id}/${t.key}`}
              forceMount
              hidden={value !== `${d.id}/${t.key}`}
              tabIndex={-1}
              className="min-w-0 px-5 py-5 outline-none sm:px-8 studio:col-span-2 studio:row-start-4 studio:py-7"
            >
              {t.panel}
            </Tabs.Content>
          )),
        )}
      </Tabs.Root>
      {/* The frame on show and its state, said as either changes: once, and
          outside the tabs, so it is there whichever is open. */}
      <p aria-live="polite" className="sr-only">
        {frame ? `${frame.position}, ${frame.label}: ${frame.said}` : ""}
      </p>
    </Studio.Provider>
  );
}

function TabTrigger({
  value,
  label,
  state,
  tone,
  testId,
}: {
  value: string;
  label: string;
  state: string | null;
  tone: Tone;
  testId: string;
}) {
  return (
    <Tabs.Trigger
      value={value}
      data-testid={testId}
      className="group/tab relative whitespace-nowrap py-3 font-sans text-[0.875rem] font-semibold text-on-surface-mid outline-none transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-transparent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[state=active]:text-foreground data-[state=active]:after:bg-primary"
    >
      {label}
      {state ? (
        <span
          className={cn("ml-1.5 text-[0.8rem]", TONE[tone], {
            "font-normal": tone === "plain" || tone === "ready",
          })}
        >
          {state}
        </span>
      ) : null}
    </Tabs.Trigger>
  );
}

function StepButton({
  label,
  testId,
  onClick,
  children,
}: {
  label: string;
  testId: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      data-testid={testId}
      onClick={onClick}
      className="hidden size-11 shrink-0 items-center justify-center rounded-pill bg-card text-foreground shadow-card outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring studio:flex [&_svg]:size-5"
    >
      {children}
    </button>
  );
}

// Every frame of the destination in the order it is sent, those switched off
// last in line where they stand, faded.
function Strip({
  frames,
  current,
  id,
  name,
  onShow,
  more,
}: {
  frames: StudioFrame[];
  current: string | undefined;
  id: string;
  name: string;
  onShow: (key: string) => void;
  more: ReactNode;
}) {
  const ref = useRef<HTMLUListElement>(null);
  // The strip alone scrolls to the chosen frame, never the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chosen frame changes
  useEffect(() => {
    const strip = ref.current;
    const item = strip?.querySelector<HTMLElement>("[aria-current=true]");
    if (!strip || !item) return;
    const [s, i] = [
      strip.getBoundingClientRect(),
      item.getBoundingClientRect(),
    ];
    strip.scrollLeft += i.left + i.width / 2 - (s.left + s.width / 2);
  }, [current]);
  return (
    <ul
      ref={ref}
      aria-label={`${name}'s frames`}
      className="-mx-5 flex min-w-0 items-start gap-4 overflow-x-auto px-5 pt-2 pb-1 [scrollbar-width:thin] sm:-mx-8 sm:px-8 studio:col-start-1 studio:row-start-2 studio:mr-0"
    >
      {frames.map((f) => (
        <li key={f.key} className="shrink-0">
          <button
            type="button"
            aria-current={f.key === current}
            aria-label={`${f.position}, ${f.label}: ${f.said}`}
            data-testid={`strip-${id}-${f.key}`}
            onClick={() => onShow(f.key)}
            className="group/frame flex min-w-[4.75rem] flex-col items-start gap-1.5 text-left outline-none studio:min-w-[5.5rem]"
          >
            {f.thumb}
            <span className="flex w-0 min-w-full flex-col font-sans leading-tight">
              <span className="line-clamp-2 text-[0.78rem] font-semibold text-foreground">
                {f.label}
              </span>
              <span
                className={cn(
                  "truncate text-[0.75rem]",
                  f.tone === "ready" ? TONE.plain : TONE[f.tone],
                )}
              >
                {f.tone === "act" || f.tone === "fail" ? f.state : f.short}
              </span>
            </span>
          </button>
        </li>
      ))}
      {more ? (
        <li className="flex w-[13rem] shrink-0 flex-col items-start gap-1.5">
          {more}
        </li>
      ) : null}
    </ul>
  );
}
