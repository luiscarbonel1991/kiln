import { MakingPrint } from "@/components/making-print";
import type {
  ModelValue,
  ProviderNote,
} from "@/components/models/model-choice";
import { BeforeAfter } from "@/components/projects/before-after";
import { ReferenceUpload } from "@/components/projects/board-actions";
import { ExactSlotArt } from "@/components/projects/exact-slot-art";
import {
  DestinationActions,
  standing,
} from "@/components/projects/export-panel";
import {
  type BatchEstimate,
  type BatchRefusal,
  GenerationPanel,
} from "@/components/projects/generation-panel";
import { GenerationPoller } from "@/components/projects/generation-poller";
import { ListingPanel } from "@/components/projects/listing-panel";
import { ListingResultsPanel } from "@/components/projects/listing-results-panel";
import { MarketBriefPanel } from "@/components/projects/market-brief-panel";
import { PhotoArt } from "@/components/projects/photo-art";
import { ProductChangedBanner } from "@/components/projects/product-changed";
import { ProductPanel } from "@/components/projects/product-panel";
import {
  ProjectStudio,
  type StudioDestination,
  type StudioTab,
} from "@/components/projects/project-studio";
import { ProjectTitle } from "@/components/projects/project-title";
import { SceneArt } from "@/components/projects/scene-art";
import { SkippedFrames } from "@/components/projects/skipped-frames";
import {
  framePosition,
  onIndexes,
  StagePrint,
  StripPrint,
  slotPosition,
  unnumbered,
} from "@/components/projects/slot-frame";
import { SlotPanel } from "@/components/projects/slot-panel";
import { VideoArt } from "@/components/projects/video-art";
import { AddVideoButton } from "@/components/projects/video-controls";
import { ReadyMark } from "@/components/ready-mark";
import { WaxDefs } from "@/components/site/wax";
import type { BrandKit } from "@/domain/brand";
import type { Card } from "@/domain/card";
import { colourTextWarning } from "@/domain/colour-text";
import {
  exactView,
  renderTextTemplate,
  textLayerColours,
} from "@/domain/exact";
import {
  frameState,
  type MountStand,
  waitingComposed,
  waitingFrames,
} from "@/domain/frame-view";
import { destinationImageSize } from "@/domain/image-size";
import { checkListing, listingDraft } from "@/domain/listing";
import { etsyListingId } from "@/domain/live-listing";
import type { SearchColumns } from "@/domain/market-brief";
import { isMockCopy, mockFrames, mockWords } from "@/domain/mock-take";
import { NO_TAKE_ROUTES, type TakeRoutes } from "@/domain/model-routing";
import {
  addVideoSlot,
  frameRealism,
  type PlanSlot,
  type ProjectPlan,
  type Realism,
  replan,
  type SlotView,
  skippedFrames,
  slotCardId,
  takesPlace,
  type VideoSettings,
  versionSource,
  videoSettings,
} from "@/domain/plan";
import {
  projectLook,
  projectProduct,
  slotLook,
  slotView,
} from "@/domain/plan-look";
import { colourOf, lookVerified, type Product } from "@/domain/product";
import { lookLabel, sameLook } from "@/domain/product-look";
import type { ProjectCost } from "@/domain/project-cost";
import type { TakeCheck } from "@/domain/qc";
import type { JobView } from "@/domain/queue";
import { threeQuarterFor } from "@/domain/scene-reference";
import { VIDEO_MOTIONS } from "@/domain/video";
import { isRenderableUrl, isVideoUrl } from "@/lib/asset-url";
import { composedPanel } from "@/lib/composed-step";
import { frameCostLine, money } from "@/lib/frame-cost";
import { type Making, makingOf } from "@/lib/making";
import { planChangeLines } from "@/lib/plan-changes";
import { plateHref } from "@/lib/plate-href";
import { plural } from "@/lib/plural";
import { projectTypeLabel } from "@/lib/project-types";
import { providerBlock } from "@/lib/provider-block";
import { realismDial } from "@/lib/realism-words";
import { CATALOG } from "@/lib/recipes";
import { dayLabel, resultsView } from "@/lib/results-view";
import { type SceneQuote, sceneOffer, takeable } from "@/lib/scene-offer";
import type { FrameSettingView } from "@/lib/setting-words";
import { type TunePlace, tuneLook, tuneView } from "@/lib/slot-tune";
import type { StudioPlace } from "@/lib/studio-place";
import { versionMark } from "@/lib/version-mark";
import type { BatchProgress } from "@/server/generation-repository";
import type { MonthLimit } from "@/server/month-limit";
import type { ProductDrift } from "@/server/product-version";
import type { ProjectBoard as Board } from "@/server/project-mapper";

export interface BoardSlot {
  slot: PlanSlot;
  cardId: string;
  card?: Card;
  view: SlotView;
  // Its state as if switched on: a slot switched off keeps that caption.
  onView: SlotView;
  // How its next take is made (frameRealism): a composed frame waits apart.
  realism: Realism | null;
}

// Each destination's slots with their card, latest job and board state.
export function boardRows(
  board: Board & { plan: ProjectPlan },
  jobs: Record<string, JobView>,
  mounts: Record<string, MountStand> = {},
) {
  const cards = new Map(board.cards.map((c) => [c.id, c]));
  return board.plan.destinations.map((d) => ({
    plan: d,
    destination: CATALOG.destinations.find((x) => x.id === d.destinationId),
    slots: d.slots.map((slot): BoardSlot => {
      const cardId = slotCardId(d.destinationId, slot.key);
      const card = cards.get(cardId);
      const stateOf = (as: PlanSlot) =>
        frameState(board.plan, d.destinationId, as, card, jobs, mounts);
      return {
        slot,
        cardId,
        card,
        view: stateOf(slot),
        onView: stateOf({ ...slot, off: false }),
        realism: frameRealism(board.plan, slot),
      };
    }),
  }));
}

// The scene slots a batch would generate (waitingFrames).
export function waitingCardIds(rows: ReturnType<typeof boardRows>): string[] {
  return waitingFrames(rows.flatMap((r) => r.slots));
}

// The scenes that can be asked for now, waiting or to review (sceneQuotes);
// a composed one has no take the model draws, and its setting is priced apart
// (settingQuotes).
export function takeableCardIds(rows: ReturnType<typeof boardRows>): string[] {
  return rows.flatMap((r) =>
    r.slots
      .filter((s) => takeable(s.slot, s.view) && s.realism !== "composed")
      .map((s) => s.cardId),
  );
}

// The wax mark a frame's print carries: only what a check that ran decided.
const takeMark = (check: TakeCheck | null | undefined) =>
  check?.status === "passed" || check?.status === "failed"
    ? check.status
    : null;

// The project's page as a studio (ProjectStudio): each destination's frames,
// one large beside its controls and all of them in a strip, its listing text,
// results and market brief behind tabs that say how they stand. Exact frames
// are drawn from the spec; scenes show their card's candidate and their job's
// progress. A server component: it draws every frame and panel, and the studio
// only shows and hides them.
export function ProjectBoard({
  projectId,
  board,
  product,
  jobs,
  generation,
  limit,
  estimate,
  mode,
  brand,
  notes,
  drift,
  earlier,
  ownPrompts,
  listingPrice,
  searchSources,
  today,
  shop,
  cost,
  takeRoutes = NO_TAKE_ROUTES,
  prompts = {},
  checks = {},
  composed = {},
  mocks,
  drafts = [],
  settings = {},
  quotes = {},
  fits = () => true,
  cutouts = true,
  place,
  chatOpen = false,
}: {
  projectId: string;
  board: Board & { plan: ProjectPlan };
  product: Product;
  jobs: Record<string, JobView>;
  // active: a job of the project, a setting's too, is still queued or
  // running, so the page keeps polling.
  generation: {
    version: string;
    batch: BatchProgress | null;
    // Kiln's own mounts of the composed frames, by the frame's card.
    mounts?: Record<string, MountStand>;
    active: boolean;
  };
  // This month's limit as the reader may know it: the owner's amounts, or a
  // member's whom to ask (monthLimit).
  limit: MonthLimit;
  estimate: BatchEstimate | BatchRefusal | null;
  // Each scene's next take as the queue would price or refuse it
  // (takeableCardIds), and whether a price fits this month's limit: asked
  // here, on the server, so only the answer reaches a member.
  quotes?: Record<string, SceneQuote>;
  fits?: (maxMicros: number) => boolean;
  // This Kiln cuts photos out (cutoutsOn).
  cutouts?: boolean;
  mode: "live" | "mock";
  brand: BrandKit | null;
  // Each provider's health (free to read): the pickers mark a provider with
  // no key or a failed last call.
  notes: ProviderNote[];
  // Whether the product changed since the project was built from it.
  drift: ProductDrift | null;
  // Cards whose current output shows an earlier version of the product.
  earlier: string[];
  // Cards that run their own prompt (they do not follow the product).
  ownPrompts: string[];
  // "≈ $0.03": the maker's text model writing a listing; null unpriced.
  listingPrice: string | null;
  // The market brief's column mappings saved per source.
  searchSources: Record<string, SearchColumns>;
  // The server's date (YYYY-MM-DD).
  today: string;
  // The connected shop that reads a listing's numbers, or null (typed).
  shop: string | null;
  // What the project's photo work has cost (live spend only).
  cost: ProjectCost | null;
  // The scenes' and the video's routes, with only the models that may run
  // here: a new take is priced at the dearest one, as the queue reserves it.
  takeRoutes?: TakeRoutes;
  // What each scene's next take sends (scenePrompts), for Tune.
  prompts?: Record<
    string,
    { prompt: string; negative: string; images: number }
  >;
  // What Kiln read in each scene's shown take, by card: null when the job
  // that made it left no check; absent when no job made it.
  checks?: Record<string, TakeCheck | null>;
  // The scenes whose shown take Kiln composed from the product's photo, by
  // card: the setting's model label.
  composed?: Record<string, string>;
  // The takes on show that a mock run made, by address (mockTakes).
  mocks: string[];
  // The Etsy drafts Kiln made from this project's destinations, newest first.
  drafts?: { destinationId: string; listingId: number }[];
  // Each frame set in a place's setting alone, by card (frameSettings).
  settings?: Record<string, FrameSettingView>;
  // Where the page's address opens it (studioPlace).
  place?: StudioPlace;
  chatOpen?: boolean;
}) {
  const rows = boardRows(board, jobs, generation.mounts);
  const frameCosts = new Map(
    (cost?.destinations ?? []).flatMap((d) =>
      d.frames.map((f) => [slotCardId(d.destinationId, f.slotKey), f] as const),
    ),
  );
  // Kiln's view of the product from a little above, while the reference is
  // the plate it was drawn beside.
  const above = threeQuarterFor(board.plan.references, board.master?.assetUrl);
  const waiting = waitingCardIds(rows);

  // Whom a member asks about a key; null for the owner.
  const ask = limit.whose === "member" ? limit.ask : null;
  // The product as the project shows it (its colour and style): exact
  // frames draw it, and scenes are made in it. Nothing real backs a look
  // without a material photo or a supplier page.
  const shown = projectProduct(product, board.plan);
  const project = projectLook(board.plan, product);
  const sceneColour = colourOf(shown, shown.defaultColour);
  // A scene may show a colour and style of its own (Tune): its look, named
  // when it is not the project's, and flagged when nothing real backs it.
  const frameLookOf = (slot: PlanSlot) => {
    if (slot.fill !== "scene") {
      return { own: null, unverified: null, textWarning: null };
    }
    const look = slotLook(board.plan, slot, product);
    const colour = colourOf(product, look.colour);
    return {
      own: sameLook(look, project) ? null : lookLabel(product, look),
      unverified: lookVerified(colour) ? null : colour.name,
      textWarning: colourTextWarning(product, look.colour),
    };
  };
  // Scenes in a colour other than the project's, by colour.
  const framesIn: Record<string, number> = {};
  for (const slot of board.plan.destinations.flatMap((d) => d.slots)) {
    if (slot.fill !== "scene" || slot.off || slot.versionOf) continue;
    const { colour } = slotLook(board.plan, slot, product);
    if (colour !== project.colour)
      framesIn[colour] = (framesIn[colour] ?? 0) + 1;
  }
  const labelOf = new Map(
    rows.flatMap((r) => r.slots.map((s) => [s.cardId, s.slot.label] as const)),
  );

  const month =
    mode === "mock"
      ? { line: "mock mode, not counted" }
      : limit.whose === "studio"
        ? {
            line: `${money(limit.spentMicros + limit.reservedMicros)} of ${money(limit.capMicros)} used`,
            studio: limit,
          }
        : { ask: limit.ask };

  const gone: string[] = [];
  const destinations = rows.flatMap(
    ({ plan, destination, slots }): StudioDestination[] => {
      if (!destination) {
        gone.push(plan.destinationId);
        return [];
      }
      // A video is not a photo: it takes no photo number and never moves;
      // a frame posted on its own takes none either.
      const places = onIndexes(
        slots.map((s) => s.slot.off === true || unnumbered(s.slot)),
      );
      const last = places.filter((p) => p !== null).length - 1;
      const approvedScenes = slots
        .filter(
          (s) =>
            s.slot.fill === "scene" && !s.slot.off && s.slot.approvedOutput,
        )
        .map((s) => ({ key: s.slot.key, label: s.slot.label }));
      const canAddVideo =
        board.master !== null &&
        addVideoSlot(board.plan, plan.destinationId, CATALOG.shotLists) !==
          null;
      const skipped = skippedFrames(plan, product, CATALOG.shotLists);
      // The places a scene can stand in: the product's, then the ones
      // this destination's market brief suggests.
      const placeOptions: TunePlace[] = [
        ...product.useContexts
          .map((p) => p.trim())
          .filter(Boolean)
          .map((place) => ({ place, from: "product" as const })),
        ...(plan.brief?.notes ?? [])
          .map((n) => n.place.trim())
          .filter(Boolean)
          .map((place) => ({ place, from: "brief" as const })),
      ];
      const results =
        destination.kind === "sale" ? resultsView(plan, today) : null;

      const frames = slots.map(({ slot, cardId, card, view, realism }, i) => {
        // The size its destination asks the next take at (2K for Etsy), as
        // the queue will; a composed frame's setting is always asked at 2K.
        const size = !card
          ? undefined
          : realism === "composed"
            ? "2k"
            : destinationImageSize(card.model.aspect, destination);
        const video =
          slot.fill === "video"
            ? videoSettings(plan, slot, destination.video, card?.model)
            : null;
        const aspect = video
          ? video.orientation === "landscape"
            ? "16:9"
            : "9:16"
          : slot.aspect;
        const off = slot.off === true;
        const waits = waitsFor(board.plan, slot);
        const position = framePosition(destination, slot, places[i], off);
        const state = stateWord(view);
        const blocked = card
          ? providerBlock(notes, card.model.provider, mode, ask)
          : null;
        // The take the print shows, to open large: none for an exact frame
        // (drawn from the spec) or a placeholder.
        const take = shownTake(slot, card);
        const making = makingOf(view, jobs[cardId]);
        const setting = settings[cardId] ?? null;
        // A composed frame is made in steps, not by a take of the model's.
        const steps =
          realism === "composed"
            ? composedPanel({
                reference: board.master !== null,
                // A take of its own in the queue, not its setting or mount.
                inBatch: making !== null && !view.composing,
                photo: product.source.kind === "photo",
                cutouts,
                setting,
                hasTake: take !== undefined,
                view,
                blocked,
                fits,
                ask,
              })
            : null;
        // A mock run's stand-in says so wherever the frame shows it.
        const mock =
          !making &&
          take !== undefined &&
          (mocks.includes(take) || isMockCopy(take))
            ? mockWords(take)
            : null;
        // A last try that failed leaves the take before it on show.
        const failed =
          !making &&
          !view.failed &&
          slot.fill !== "exact" &&
          isRenderableUrl(take) &&
          jobs[cardId]?.status === "failed";
        const note = failed
          ? mock
            ? // It breaks before "mock" alone: the try failed, not the mock.
              "Last\u00a0take\u00a0failed\u00a0· mock"
            : "Last take failed"
          : mock?.mark;
        const art = (at: "print" | "strip") => (
          <FrameArt
            slot={slot}
            cardId={cardId}
            card={card}
            video={video}
            product={shown}
            brand={brand}
            alt={`${slotPosition(destination, places[i])}, as on the listing`}
            at={at}
            making={making}
            word={state}
            note={note}
          />
        );
        return {
          key: slot.key,
          position,
          short: off
            ? "Off"
            : view.state === "queued" ||
                view.state === "generating" ||
                view.state === "retrying" ||
                view.state === "mounting"
              ? state
              : slot.fill === "video"
                ? "Video"
                : slot.standalone
                  ? state
                  : position.replace(`${destination.name} photo`, "Photo"),
          label: slot.label,
          state,
          said: `${failed ? "Last take failed, showing the one before" : state}${mock ? `, ${mock.said}` : ""}`,
          tone: view.failed
            ? ("fail" as const)
            : view.state === "to-review"
              ? ("act" as const)
              : ("plain" as const),
          thumb: (
            <StripPrint aspect={aspect} off={off} mock={mock !== null}>
              {art("strip")}
            </StripPrint>
          ),
          print: (
            <StagePrint
              aspect={aspect}
              off={off}
              name={position}
              testId={`slot-${plan.destinationId}-${slot.key}`}
              // While the next take is made, the mark would be the old one's;
              // a tick on a mock would vouch for a scene nobody made.
              check={
                composed[cardId] || making || mock
                  ? null
                  : takeMark(checks[cardId])
              }
              zoom={
                isRenderableUrl(take)
                  ? {
                      src: take,
                      type: isVideoUrl(take) ? "video" : "image",
                      mock: mock !== null,
                    }
                  : undefined
              }
            >
              {slot.before && !video && slot.fill !== "photo" ? (
                <BeforeAfter before={slot.before} testId={`before-${cardId}`}>
                  {art("print")}
                </BeforeAfter>
              ) : (
                art("print")
              )}
            </StagePrint>
          ),
          panel: (
            <SlotPanel
              projectId={projectId}
              productId={product.id}
              destinationId={plan.destinationId}
              slot={slot}
              cardId={cardId}
              position={position}
              state={state}
              view={view}
              tune={tuneView({
                slot,
                card,
                view,
                job: jobs[cardId],
                places: placeOptions,
                above: slotView(
                  board.plan,
                  slot,
                  board.master?.assetUrl,
                  product,
                ),
                look: tuneLook(product, board.plan, slot),
                // A composed frame's take is mounted: this is never sent.
                prompt:
                  realism === "composed" ? null : (prompts[cardId] ?? null),
                check: checks[cardId] ?? null,
              })}
              offer={
                steps
                  ? null
                  : sceneOffer({
                      slot,
                      card,
                      view,
                      quote: quotes[cardId],
                      blocked,
                      waits: waits !== null,
                      fits,
                      ask,
                    })
              }
              realism={realismDial({
                plan: board.plan,
                slot,
                photo: product.source.kind === "photo",
                cutouts,
                view,
                setting: setting?.state ?? null,
                made: composed[cardId] ? "composed" : "generated",
              })}
              step={steps?.footer ?? null}
              waitsFor={waits}
              hasReference={board.master !== null}
              look={frameLookOf(slot)}
              check={checks[cardId]}
              composed={composed[cardId] ?? null}
              mock={mock?.line}
              blocked={blocked}
              model={card ? (card.model as ModelValue) : null}
              frame={card ? { aspect: card.model.aspect, size } : undefined}
              notes={notes}
              setting={steps ? steps.setting : setting}
              mark={
                earlier.includes(cardId)
                  ? "earlier version of the product"
                  : versionMark(board.plan, slot, { waits: false })
              }
              cost={frameCostLine(frameCosts.get(cardId), mode)}
              ranOn={jobs[cardId]?.ranOn}
              video={
                video && card
                  ? {
                      settings: video,
                      scenes: approvedScenes,
                      rendered: card.outputs.length > 0,
                      month,
                      route: takeRoutes.video,
                    }
                  : null
              }
              order={
                // A video never moves, nor a frame posted on its own.
                video || slot.standalone || places[i] === null
                  ? null
                  : {
                      place: places[i],
                      last,
                      firstLabel:
                        destination.kind === "sale"
                          ? "Make photo 1"
                          : "Make slide 1",
                    }
              }
            />
          ),
        };
      });

      const tabs: StudioTab[] = [];
      if (destination.text) {
        const listing = plan.listing ?? listingDraft(product, destination.text);
        // What the channel would refuse, not what it could do better.
        const errors = checkListing(listing, product, destination.text).filter(
          (i) => i.severity === "error",
        ).length;
        tabs.push({
          key: "text",
          label: "Listing text",
          state:
            errors > 0
              ? `${errors} to fix`
              : plan.listing
                ? "Ready"
                : "Draft, not saved",
          tone: errors > 0 ? "fail" : plan.listing ? "ready" : "plain",
          panel: (
            <ListingPanel
              key={JSON.stringify(plan.listing ?? null)}
              projectId={projectId}
              destinationId={plan.destinationId}
              destinationName={destination.name}
              initial={listing}
              saved={plan.listing !== undefined}
              product={product}
              rules={destination.text}
              writePrice={listingPrice}
              brief={plan.brief}
            />
          ),
        });
      }
      if (destination.kind === "sale") {
        const due = results?.following
          ? results.reads.filter((r) => r.due).length
          : 0;
        tabs.push({
          key: "results",
          label: "Results",
          state:
            due > 0
              ? `${plural(due, "read")} due`
              : results?.following
                ? results.next
                  ? `Next ${dayLabel(results.next.dueOn)}`
                  : "All read"
                : results
                  ? null
                  : "After export",
          tone: due > 0 ? "act" : "plain",
          panel: (
            <ListingResultsPanel
              key={`results-${JSON.stringify(results)}-${plan.listingUrl ?? ""}`}
              projectId={projectId}
              destinationId={plan.destinationId}
              destinationName={destination.name}
              listingUrl={plan.listingUrl ?? null}
              view={results}
              today={today}
              shop={shop}
            />
          ),
        });
        tabs.push({
          key: "brief",
          label: "Market brief",
          state: plan.brief ? "Added" : "Optional",
          tone: plan.brief ? "ready" : "plain",
          panel: (
            <MarketBriefPanel
              key={`brief-${JSON.stringify(plan.brief ?? null)}`}
              projectId={projectId}
              destinationId={plan.destinationId}
              destinationName={destination.name}
              initial={plan.brief}
              product={product}
              sources={searchSources}
              frames={slots
                .filter(
                  (s) =>
                    s.slot.fill === "scene" &&
                    !s.slot.off &&
                    takesPlace(s.slot),
                )
                .map((s) => ({ key: s.slot.key, label: s.slot.label }))}
              today={today}
            />
          ),
        });
      }

      const s = standing(slots);
      const listingId = plan.listingUrl ? etsyListingId(plan.listingUrl) : null;
      return [
        {
          id: plan.destinationId,
          name: destination.name,
          ready: `${s.ready} of ${s.on}`,
          // What waits on the maker there, said while another is on show.
          asks:
            s.failed > 0
              ? `${s.failed} failed`
              : s.toReview > 0
                ? `${s.toReview} to review`
                : null,
          framesState:
            s.failed > 0
              ? `${s.failed} failed`
              : s.toReview > 0
                ? `${s.toReview} to review`
                : s.generating > 0
                  ? `${s.generating} generating`
                  : s.waiting > 0
                    ? `${s.waiting} waiting`
                    : `${s.on}${s.off > 0 ? `, ${s.off} off` : ""}`,
          framesTone: s.failed > 0 ? "fail" : s.toReview > 0 ? "act" : "plain",
          frames,
          tabs,
          actions: (
            <DestinationActions
              projectId={projectId}
              plan={plan}
              destination={destination}
              slots={slots}
              cost={
                mode === "live"
                  ? (cost?.destinations.find(
                      (d) => d.destinationId === plan.destinationId,
                    ) ?? null)
                  : null
              }
              approvedEarlier={
                slots.filter(
                  (x) =>
                    !x.slot.off &&
                    x.slot.approvedOutput &&
                    earlier.includes(x.cardId),
                ).length
              }
              mocks={
                mode === "live"
                  ? mockFrames(board.plan, plan.destinationId, mocks)
                  : []
              }
              listingId={
                drafts.find((d) => d.destinationId === plan.destinationId)
                  ?.listingId
              }
            />
          ),
          more:
            canAddVideo || skipped.length > 0 ? (
              <>
                {canAddVideo ? (
                  <AddVideoButton
                    projectId={projectId}
                    destinationId={plan.destinationId}
                  />
                ) : null}
                <SkippedFrames
                  frames={skipped}
                  testId={`board-skipped-${plan.destinationId}`}
                />
              </>
            ) : null,
          link: plan.listingUrl ? (
            <a
              href={plan.listingUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`live-listing-${plan.destinationId}`}
              className="font-sans text-[0.82rem] font-semibold text-primary hover:underline"
            >
              Live listing{listingId ? ` ${listingId}` : ""}
            </a>
          ) : null,
        },
      ];
    },
  );

  const banner =
    drift?.stale || !board.master || gone.length > 0 ? (
      <>
        {drift?.stale ? (
          <ProductChangedBanner
            projectId={projectId}
            changed={drift.changed}
            ownPrompts={ownPrompts.map((id) => labelOf.get(id) ?? id)}
            planChanges={(() => {
              const next = replan(board.plan, product, CATALOG.shotLists);
              return planChangeLines(next.changes, next.redeliver);
            })()}
          />
        ) : null}
        {board.master ? null : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-card p-5 shadow-card">
            <p className="max-w-[640px] font-sans text-[0.85rem] leading-snug text-foreground">
              Scenes need one image of the product to edit: a photo, or the
              plate your own renderer makes. Exact frames are already done.
            </p>
            <ReferenceUpload projectId={projectId} testId="reference-upload" />
          </div>
        )}
        {gone.map((id) => (
          <p key={id} className="font-sans text-[0.8rem] text-on-surface-mid">
            Destination "{id}" is no longer in the catalog.
          </p>
        ))}
      </>
    ) : null;

  return (
    <main className="mx-auto w-full max-w-[1760px]">
      <ReadyMark page="board" />
      <WaxDefs />
      <ProjectStudio
        initial={
          place ?? {
            destination: destinations[0]?.id ?? "",
            tab: "frames",
            frame: null,
          }
        }
        chatOpen={chatOpen}
        title={
          <ProjectTitle key="title" projectId={projectId} name={board.name} />
        }
        product={
          <ProductPanel
            key="product"
            projectId={projectId}
            type={projectTypeLabel(board.type)}
            product={product}
            reference={board.master?.assetUrl ?? null}
            above={above?.assetUrl ?? null}
            scenes={sceneColour.key}
            frames={framesIn}
            cost={cost}
            mode={mode}
          />
        }
        banner={banner}
        destinations={destinations}
        generate={
          board.master ? (
            <GenerationPanel
              key="generate"
              projectId={projectId}
              cardIds={waiting}
              estimate={estimate}
              batch={generation.batch}
              limit={limit}
              mode={mode}
              staleProduct={drift?.stale === true}
              composed={waitingComposed(rows.flatMap((r) => r.slots)).length}
            />
          ) : null
        }
      />
      <GenerationPoller
        projectId={projectId}
        version={generation.version}
        active={generation.active}
      />
    </main>
  );
}

// The scene a frame is made from, or repeats, while it is not approved.
function waitsFor(plan: ProjectPlan, slot: PlanSlot) {
  const source = slot.versionOf ? versionSource(plan, slot) : undefined;
  if (!source || source.slot.approvedOutput) return null;
  const own = plan.destinations.some(
    (d) => d.destinationId === source.destinationId && d.slots.includes(slot),
  );
  const shop =
    CATALOG.destinations.find((d) => d.id === source.destinationId)?.name ??
    source.destinationId;
  return {
    destinationId: source.destinationId,
    slotKey: source.slot.key,
    off: source.slot.off === true,
    name: own ? source.slot.label : `${shop}'s ${source.slot.label}`,
  };
}

// A frame's state in the maker's words.
function stateWord(view: SlotView): string {
  if (view.failed) return "Failed";
  switch (view.state) {
    case "off":
      return "Off";
    case "exact":
      return "Ready";
    case "kept":
      return "Your photo";
    case "queued":
      return view.inBatch ? "Queued" : "Waiting";
    case "generating":
      return "Generating";
    case "retrying":
      return "Retrying";
    case "mounting":
      return "Mounting";
    case "to-review":
      return "To review";
    case "approved":
      return "Approved";
    case "delivered":
      return "Delivered";
  }
}

// The take a frame shows, when it shows one.
function shownTake(slot: PlanSlot, card: Card | undefined): string | undefined {
  if (slot.fill === "photo") return slot.photo;
  if (slot.fill === "shared") return slot.approvedOutput;
  return slot.exact ? undefined : card?.outputs[0];
}

// What a frame shows: its clip, the maker's photo, the exact drawing or the
// scene's take. In the strip it is a picture alone, with no player.
function FrameArt({
  slot,
  cardId,
  card,
  video,
  product,
  brand,
  alt,
  at,
  making,
  word,
  note,
}: {
  slot: PlanSlot;
  cardId: string;
  card?: Card;
  video: VideoSettings | null;
  product: Product;
  brand: BrandKit | null;
  alt: string;
  at: "print" | "strip";
  making: Making | null;
  // Its state in a word, and what to say of a take that is not being made.
  word: string;
  note?: string;
}) {
  const made = {
    making,
    word: at === "print" ? word : undefined,
    note: at === "print" ? note : undefined,
    // Clear of a clip's own controls, beside the button that opens it large.
    noteClassName: isVideoUrl(shownTake(slot, card) ?? "")
      ? "top-2.5 bottom-auto left-[3.125rem] max-w-[calc(100%-3.625rem)]"
      : undefined,
    still: at === "strip",
  };
  if (video) {
    return (
      <MakingPrint {...made} take={card?.outputs[0]}>
        <VideoArt
          seed={cardId}
          output={card?.outputs[0]}
          startFrame={video.startFrame}
          still={at === "strip" || making !== null}
          caption={
            video.startFrame
              ? `${VIDEO_MOTIONS[video.motion].label} · ${video.seconds} s`
              : "Approve a scene to animate"
          }
        />
      </MakingPrint>
    );
  }
  if (slot.fill === "photo" && slot.photo) {
    return <PhotoArt url={slot.photo} alt={at === "strip" ? "" : alt} />;
  }
  if (slot.exact) {
    return (
      <ExactSlotArt
        view={exactView(slot.exact, product, slot.textTemplate, brand)}
        aspect={slot.aspect}
        plate={plateHref(product)}
        ids={`${cardId}-${at}-`}
      />
    );
  }
  return (
    <MakingPrint {...made} take={shownTake(slot, card)}>
      <SceneArt
        seed={cardId}
        output={shownTake(slot, card)}
        text={
          slot.textTemplate
            ? renderTextTemplate(slot.textTemplate, product)
            : undefined
        }
        band={textLayerColours(brand)}
        aspect={slot.aspect}
      />
    </MakingPrint>
  );
}
