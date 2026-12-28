import Link from "next/link";
import type { ReactNode } from "react";
import type {
  ModelValue,
  ProviderNote,
} from "@/components/models/model-choice";
import {
  ApproveButton,
  ReferenceUpload,
  SlotOrder,
  SlotSwitch,
} from "@/components/projects/board-actions";
import { UNVERIFIED_TITLE } from "@/components/projects/board-colours";
import { ControlRow } from "@/components/projects/control-row";
import { GoToFrame } from "@/components/projects/project-studio";
import {
  SlotComposed,
  SlotOvertaken,
} from "@/components/projects/slot-composed";
import { SlotModel } from "@/components/projects/slot-model";
import { SlotPanelSection } from "@/components/projects/slot-panel-state";
import { SlotRealism } from "@/components/projects/slot-realism";
import { SlotSetting } from "@/components/projects/slot-setting";
import { SlotTune, TakeButton } from "@/components/projects/slot-tune";
import { TakeCheckChips } from "@/components/projects/take-check";
import { VideoControls, VideoMake } from "@/components/projects/video-controls";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ImageSize } from "@/domain/model-defaults";
import type { Route } from "@/domain/model-routing";
import type { PlanSlot, SlotView, VideoSettings } from "@/domain/plan";
import type { TakeCheck } from "@/domain/qc";
import { askHref } from "@/lib/ask-frame";
import { type ComposedFooter, NO_STEP } from "@/lib/composed-step";
import { IN_PROGRESS, NO_REFERENCE } from "@/lib/frame-words";
import type { RealismDial } from "@/lib/realism-words";
import type { SceneOffer } from "@/lib/scene-offer";
import { type FrameSettingView, PROVIDERS_HREF } from "@/lib/setting-words";
import type { TuneView } from "@/lib/slot-tune";
import { cn } from "@/lib/utils";

const NOTE = "font-sans text-[0.78rem] leading-snug";
const LINK =
  "font-sans text-[0.8rem] font-semibold text-on-surface-mid hover:text-foreground hover:underline";

// The chosen frame's panel, beside its print: what it is for, what is known
// about its take, every choice it takes, and at the foot the one thing to do
// next (approve it, make it, take it again).
export function SlotPanel({
  projectId,
  productId,
  destinationId,
  slot,
  cardId,
  position,
  state,
  view,
  tune,
  offer,
  waitsFor = null,
  hasReference,
  look,
  check,
  blocked,
  order,
  video,
  model,
  frame,
  notes,
  setting = null,
  realism = null,
  step = null,
  composed = null,
  mock,
  mark,
  cost,
  ranOn,
}: {
  projectId: string;
  productId: string;
  destinationId: string;
  slot: PlanSlot;
  cardId: string;
  position: string;
  // Its state in a word.
  state: string;
  view: SlotView;
  // The scene's knobs (a slot planned with them), else null.
  tune: TuneView | null;
  // What can be made of a scene now, as the queue would answer; null when it
  // is no scene, or nothing can be asked of it in this state.
  offer: SceneOffer | null;
  // The scene it is made from, or repeats, while that one is not approved.
  waitsFor?: {
    destinationId: string;
    slotKey: string;
    name: string;
    off: boolean;
  } | null;
  hasReference: boolean;
  // The scene's look when it is not the project's, and its colour when
  // nothing real backs it; else null.
  look: {
    own: string | null;
    unverified: string | null;
    // What in the product's text contradicts the frame's colour.
    textWarning: string | null;
  };
  // What Kiln read in the shown take (null: never checked); undefined
  // when no job made it.
  check?: TakeCheck | null;
  // Why the card's provider cannot take a paid call now; else null.
  blocked: string | null;
  order: { place: number; last: number; firstLabel: string } | null;
  video: {
    settings: VideoSettings;
    scenes: { key: string; label: string }[];
    rendered: boolean;
    month: { line: string } | { ask: string };
    route: Route | null;
  } | null;
  model: ModelValue | null;
  // The frame its model picker prices at: its aspect and the size its
  // destination asks for.
  frame?: { aspect?: string; size?: ImageSize };
  notes: ProviderNote[];
  // The frame's setting alone (a frame set in a place), else null.
  setting?: FrameSettingView | null;
  // How its next take is made; null for a frame with nothing to choose.
  realism?: RealismDial | null;
  // A frame set to Composed: its next step, which stands in for the takes the
  // model draws (offer is null then); else null.
  step?: ComposedFooter | null;
  // The setting's model label when Kiln composed the shown take from the
  // product's photo; it has no check of its own.
  composed?: string | null;
  // What to say of the shown take when a mock run made it.
  mock?: string;
  // A note on what the print shows ("earlier version of the product").
  mark?: string;
  // What the frame has cost so far, its takes included ("$0.12 · 2 takes").
  cost?: string;
  // Its latest take moved down its route: the model it ran on, from which,
  // and why (never switched unseen).
  ranOn?: { label: string; from: string; reason: string };
}) {
  const ids = { projectId, destinationId, slotKey: slot.key };
  const off = view.state === "off";
  const scene = slot.fill === "scene";
  const taken =
    view.state === "to-review" ||
    view.state === "approved" ||
    view.state === "delivered";
  const busy =
    view.inBatch === true ||
    view.state === "generating" ||
    view.state === "retrying";
  const toggle = <SlotSwitch {...ids} off={off} />;

  const facts: ReactNode[] = [];
  if (mock) {
    facts.push(
      <span
        key="mock"
        data-testid={`slot-mock-${cardId}`}
        className="text-prov-brand"
      >
        {mock}
      </span>,
    );
  }
  if (mark) {
    facts.push(
      <span key="mark" className="text-prov-brand">
        {mark}
      </span>,
    );
  }
  if (scene && look.own) {
    facts.push(
      <span
        key="look"
        data-testid={`slot-look-${cardId}`}
        className="text-prov-brand"
      >
        in {look.own}
      </span>,
    );
  }
  if (scene && look.unverified) {
    facts.push(
      <span
        key="unverified"
        title={UNVERIFIED_TITLE}
        data-testid="unverified-look"
        className="text-prov-brand"
      >
        unverified look · {look.unverified}
      </span>,
    );
  }
  if (scene && look.textWarning) {
    facts.push(
      <span
        key="text-warning"
        data-testid={`slot-text-warning-${cardId}`}
        className="text-fail"
      >
        {look.textWarning}
      </span>,
    );
  }
  if (scene && slot.key === "scale") {
    // Plans from before M4 kept an AI scale scene; its size cue can lie
    // (new plans draw the scale exactly).
    facts.push(
      <span key="scale" className="text-prov-brand">
        AI scale · unverified
      </span>,
    );
  }
  if (scene && taken && composed) {
    facts.push(
      <span
        key="composed"
        data-testid={`slot-composed-${cardId}`}
        className="text-prov-image [overflow-wrap:anywhere]"
      >
        composed · your photo on a {mock ? "mock" : composed} setting
      </span>,
    );
  } else if (scene && taken && !mock && check !== undefined) {
    facts.push(
      <TakeCheckChips key="check" {...ids} cardId={cardId} check={check} />,
    );
  }
  if (cost) {
    facts.push(
      <span key="cost" data-testid="frame-cost" className="text-on-surface-mid">
        {cost}
      </span>,
    );
  }
  if (ranOn && !mock) {
    facts.push(
      <span key="ran-on" data-testid="frame-ran-on" className="text-prov-image">
        {ranOn.label} · from {ranOn.from}: {ranOn.reason}
      </span>,
    );
  }

  // Something in them to read before approving, or before paying again.
  const caution =
    scene &&
    (Boolean(look.textWarning) ||
      slot.key === "scale" ||
      (taken && !composed && !mock && check?.status === "failed"));
  const factsLine =
    facts.length > 0 ? (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-field bg-surface-soft px-3 py-2.5 font-mono text-[0.68rem] leading-snug">
        {facts}
      </div>
    ) : null;

  // Why the last take failed, said over the one before it too, until another
  // is on its way.
  const failure = busy ? null : (view.error ?? tune?.error);

  const ordering = order ? (
    <ControlRow label="Order">
      <SlotOrder {...ids} {...order} />
    </ControlRow>
  ) : null;
  const modelRow =
    hasReference && model ? (
      <ControlRow label="Model" top>
        <SlotModel
          projectId={projectId}
          cardId={cardId}
          kind="image"
          value={model}
          notes={notes}
          frame={frame}
          disabled={busy}
        />
      </ControlRow>
    ) : null;
  const productHref = `/products/${productId}?back=${encodeURIComponent(`/projects/${projectId}?destination=${destinationId}&frame=${slot.key}`)}`;
  const settingRow = setting ? (
    <ControlRow label="Empty scene">
      <SlotSetting {...ids} setting={setting} productHref={productHref} />
    </ControlRow>
  ) : null;
  const testRow = offer?.test ? (
    <ControlRow
      label="Try it first"
      note="Low quality, to check the direction. Never approved."
    >
      <TakeButton
        projectId={projectId}
        cardId={cardId}
        price={offer.test}
        label="Test take"
        test
        testId={`tune-${destinationId}-${slot.key}-test-take`}
      />
    </ControlRow>
  ) : null;

  // What the frame shows is not made here: a line says where it comes from.
  const source =
    slot.fill === "exact"
      ? "Drawn from your product, free. It changes when the product does."
      : slot.fill === "photo"
        ? "Your own photo, kept as it is."
        : slot.fill === "shared"
          ? "Free: it repeats a scene you approve once."
          : null;

  // The one thing to do next, then what else the frame can do.
  // On a composed frame the approval leads, but for a setting that waits for
  // its mount: the take on show is then the one it replaces.
  const mountLeads = step?.action === "mount";
  const decide =
    (scene || slot.fill === "video") && taken && !view.test ? (
      <ApproveButton
        {...ids}
        approved={view.state !== "to-review"}
        second={mountLeads}
        tall={step !== null}
      />
    ) : null;
  const approval = decide ? <div className="flex">{decide}</div> : null;
  const testTake = view.state === "to-review" && view.test === true;
  const first = view.state === "queued";
  const take = offer?.next ? (
    <TakeButton
      projectId={projectId}
      cardId={cardId}
      price={offer.next}
      label={
        first
          ? "Generate this scene"
          : view.test
            ? "Make the full take"
            : "Take it again"
      }
      variant={first || view.test ? "default" : "accent"}
      testId={
        first
          ? `slot-${destinationId}-${slot.key}-generate`
          : `tune-${destinationId}-${slot.key}-take`
      }
    />
  ) : null;
  const undecided = view.state === "to-review" || view.state === "queued";

  return (
    <SlotPanelSection
      aria-label={slot.label}
      data-testid={`slot-${destinationId}-${slot.key}`}
      data-state={view.state}
      className="flex min-h-0 flex-col rounded-card bg-card shadow-card studio:h-full"
    >
      {/* Beside the print, all but the foot scrolls. Under it, in one column,
          the foot comes right after what the frame is and how it stands, so
          the print and its next step are seen together; the rest follows. */}
      <div className="contents studio:flex studio:min-h-0 studio:flex-1 studio:flex-col studio:gap-3.5 studio:overflow-y-auto studio:p-5">
        <div className="flex flex-col gap-3.5 px-5 pt-5 studio:contents">
          <header className="flex flex-col gap-1">
            <p className="font-sans text-[0.8rem] text-on-surface-mid">
              {position}
              {off ? null : (
                <>
                  ,{" "}
                  <span
                    className={cn(
                      view.state === "to-review" &&
                        "font-semibold text-primary",
                      view.failed && "font-semibold text-fail",
                    )}
                  >
                    {state}
                  </span>
                </>
              )}
            </p>
            {/* Takes the focus when a control in here opens another frame. */}
            <h2
              tabIndex={-1}
              className="font-serif text-[1.375rem] leading-tight text-foreground outline-none"
              style={{ fontVariationSettings: "'opsz' 40" }}
            >
              {slot.label}
            </h2>
            <p className="font-sans text-[0.85rem] leading-snug text-on-surface-mid">
              {slot.purpose}
            </p>
          </header>

          {off ? (
            <p className={cn(NOTE, "text-on-surface-mid")}>
              Switched off: it is not exported, and nothing is made for it.
            </p>
          ) : (
            <>
              {failure ? (
                <p
                  data-testid={`slot-error-${cardId}`}
                  className={cn(NOTE, "text-fail [overflow-wrap:anywhere]")}
                >
                  {view.failed ? "Failed" : "Last take failed"}: {failure}
                </p>
              ) : null}
              {scene ? (
                // Mounted before the line, and through a turn of the dial; its
                // margin gives back the gap while it is empty.
                <div aria-live="polite" className={testTake ? "" : "-mb-3.5"}>
                  {testTake ? (
                    <p
                      data-testid={`slot-test-${cardId}`}
                      className={cn(NOTE, "text-prov-brand")}
                    >
                      A test take, at low quality.{" "}
                      {step
                        ? "It cannot be approved."
                        : "Make the full take to approve it."}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {caution ? factsLine : null}
            </>
          )}
        </div>
        {off ? null : (
          <div className="order-2 flex flex-col gap-3.5 border-border-soft border-t p-5 not-has-[>:not(:empty)]:hidden studio:contents">
            {caution ? null : factsLine}
            {source ? (
              <p className={cn(NOTE, "text-on-surface-mid")}>{source}</p>
            ) : null}
            {realism ? <SlotRealism {...ids} dial={realism} /> : null}
            {scene && tune ? (
              <SlotTune {...ids} tune={tune}>
                {modelRow}
                {settingRow}
                {ordering}
                {testRow}
              </SlotTune>
            ) : (
              <div className="flex flex-col gap-2.5 empty:hidden">
                {scene ? modelRow : null}
                {scene ? settingRow : null}
                {slot.fill === "video" && video && model ? (
                  <VideoControls
                    {...ids}
                    cardId={cardId}
                    model={model}
                    notes={notes}
                    settings={video.settings}
                    scenes={video.scenes}
                    busy={busy}
                  />
                ) : null}
                {ordering}
                {testRow}
              </div>
            )}
          </div>
        )}
      </div>

      <footer className="order-1 flex flex-col gap-2 border-border-soft px-5 pt-3.5 pb-3 studio:order-none studio:border-t">
        {scene ? (
          <SlotOvertaken
            id={`slot-${destinationId}-${slot.key}`}
            now={off ? "off" : step ? "composed" : null}
          />
        ) : null}
        {off ? (
          <div className="flex justify-center">{toggle}</div>
        ) : (
          <>
            {step && !mountLeads ? approval : null}
            {realism || step ? (
              <SlotComposed
                {...ids}
                footer={step ?? NO_STEP}
                productHref={`${productHref}${step?.cutout ? "#cutout" : ""}`}
                mount={setting?.mount ?? null}
              />
            ) : null}
            {mountLeads ? approval : null}
            {(scene || slot.fill === "video") && !hasReference ? (
              <div className="flex flex-col gap-2">
                {step ? null : (
                  <p className={cn(NOTE, "text-on-surface-mid")}>
                    {NO_REFERENCE}
                  </p>
                )}
                <ReferenceUpload
                  projectId={projectId}
                  testId={`slot-${destinationId}-${slot.key}-reference-upload`}
                />
              </div>
            ) : null}
            {busy && !step ? (
              <p className={cn(NOTE, "text-on-surface-mid")}>{IN_PROGRESS}</p>
            ) : null}
            {waitsFor && undecided && !busy ? (
              <div className="flex flex-col gap-2">
                <p className={cn(NOTE, "text-on-surface-mid")}>
                  {waitsFor.off
                    ? `It comes from ${waitsFor.name}, which is switched off: switch that one on first.`
                    : taken
                      ? `To take it again, approve ${waitsFor.name} first: it is made from it.`
                      : scene
                        ? `It is made from ${waitsFor.name}: approve that one first.`
                        : `It repeats ${waitsFor.name}, once you approve it there.`}
                </p>
                <GoToFrame
                  destinationId={waitsFor.destinationId}
                  slotKey={waitsFor.slotKey}
                  testId={`slot-${destinationId}-${slot.key}-go-to-source`}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "lg" }),
                    "h-auto min-h-9 whitespace-normal rounded-pill py-2 font-semibold",
                  )}
                >
                  Go to {waitsFor.name}
                </GoToFrame>
              </div>
            ) : null}
            {slot.fill === "exact" ? (
              <Button
                asChild
                size="lg"
                variant="outline"
                className="rounded-pill font-semibold"
                data-testid={`slot-${destinationId}-${slot.key}-edit-product`}
              >
                <Link href={productHref}>Edit product</Link>
              </Button>
            ) : null}
            {!step && (decide || take) ? (
              <div className="order-first flex flex-col gap-2">
                {approval}
                {take}
              </div>
            ) : null}
            {offer?.refusal ? (
              <div className="flex flex-col items-start gap-2">
                <p
                  data-testid={`tune-${destinationId}-${slot.key}-blocked`}
                  className={cn(NOTE, "text-fail")}
                >
                  {offer.refusal}
                </p>
                {offer.providers ? (
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="rounded-pill"
                    data-testid={`slot-${destinationId}-${slot.key}-providers`}
                  >
                    <Link href={PROVIDERS_HREF}>Open Settings → Providers</Link>
                  </Button>
                ) : null}
              </div>
            ) : null}
            {slot.fill === "video" &&
            video &&
            model &&
            hasReference &&
            !busy ? (
              <VideoMake
                {...ids}
                cardId={cardId}
                model={model}
                settings={video.settings}
                scenes={video.scenes}
                busy={busy}
                rendered={video.rendered}
                month={video.month}
                route={video.route}
                blocked={blocked}
              />
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {scene || slot.fill === "video" ? (
                <Link
                  href={askHref(projectId, cardId)}
                  scroll={false}
                  aria-label={`Ask Kiln about ${slot.label}`}
                  data-testid={`slot-${destinationId}-${slot.key}-ask`}
                  className={LINK}
                >
                  Ask Kiln
                </Link>
              ) : null}
              {scene && hasReference ? (
                <Link
                  href={`/projects/${projectId}/editor?card=${encodeURIComponent(cardId)}`}
                  data-testid={`slot-${destinationId}-${slot.key}-editor`}
                  className={LINK}
                >
                  Open in editor
                </Link>
              ) : null}
              {view.inBatch ? null : toggle}
            </div>
          </>
        )}
      </footer>
    </SlotPanelSection>
  );
}
