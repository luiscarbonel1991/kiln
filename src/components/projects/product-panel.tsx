import Link from "next/link";
import type { ReactNode } from "react";
import { BoardColours } from "@/components/projects/board-colours";
import { PanelButton } from "@/components/ui/panel-button";
import { buyerSizeLabel, type Product } from "@/domain/product";
import type { ProjectCost } from "@/domain/project-cost";
import { isRenderableUrl } from "@/lib/asset-url";
import { money } from "@/lib/frame-cost";
import { plural } from "@/lib/plural";

// The product beside the project's name: its reference, size, material and
// colours at a glance; what every scene is held to, and what the project has
// cost, a click away.
export function ProductPanel({
  projectId,
  type,
  product,
  reference,
  above,
  scenes,
  frames,
  cost,
  mode,
}: {
  projectId: string;
  // "Product launch": what kind of project it is.
  type: string;
  product: Product;
  reference: string | null;
  // Kiln's view of the product from a little above, when it has one.
  above: string | null;
  scenes: string;
  frames: Record<string, number>;
  cost: ProjectCost | null;
  mode: "live" | "mock";
}) {
  const image = isRenderableUrl(reference) ? reference : null;
  const facts = `${buyerSizeLabel(product)}, ${product.material}`;
  return (
    <PanelButton
      title={`${product.name}: the product`}
      data-testid="product-panel-open"
      className="inline-flex min-w-0 max-w-full items-center gap-2.5 rounded-pill bg-card py-1 pr-4 pl-1 font-sans text-[0.82rem] font-medium text-foreground shadow-card ring-1 ring-border-soft outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
      trigger={
        <>
          <span className="size-8 shrink-0 overflow-hidden rounded-pill bg-surface-soft">
            {image ? (
              // biome-ignore lint/performance/noImgElement: durable storage URL, not using next/image in this studio
              <img src={image} alt="" className="h-full w-full object-cover" />
            ) : null}
          </span>
          <span className="truncate">{facts}</span>
          <span className="flex shrink-0 pl-1">
            {product.colours.slice(0, 5).map((c) => (
              <span
                key={c.key}
                aria-hidden
                className="-ml-1 size-3.5 rounded-pill border-2 border-card"
                style={{ background: c.face }}
              />
            ))}
          </span>
        </>
      }
    >
      <div className="flex flex-col gap-0.5">
        <p className="font-sans text-[0.75rem] text-on-surface-mid">{type}</p>
        <h2 className="font-serif text-lg leading-tight text-foreground">
          {product.name}
        </h2>
        <p className="font-sans text-[0.8rem] text-on-surface-mid">{facts}</p>
        <Link
          href={`/products/${product.id}?back=${encodeURIComponent(`/projects/${projectId}`)}`}
          data-testid="board-edit-product"
          className="mt-1 self-start font-sans text-[0.8rem] font-semibold text-primary hover:underline"
        >
          Edit product
        </Link>
      </div>
      {image ? (
        <View src={image} alt="Product reference">
          {above
            ? "Scenes at eye level edit this image, so the product stays true."
            : "Every scene edits this image, so the product stays true."}
        </View>
      ) : null}
      {isRenderableUrl(above) ? (
        <View
          src={above}
          alt="The product seen from a little above"
          testId="reference-above"
        >
          <span className="font-semibold text-foreground">
            Seen from a little above
          </span>
          <br />
          Kiln drew it from the plate, free. Scenes looking down edit it, so the
          part lying flat shows.
        </View>
      ) : null}
      <BoardColours product={product} scenes={scenes} frames={frames} />
      <Cost cost={cost} mode={mode} />
    </PanelButton>
  );
}

function View({
  src,
  alt,
  testId,
  children,
}: {
  src: string;
  alt: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div data-testid={testId} className="flex items-center gap-3">
      <div className="size-14 flex-shrink-0 overflow-hidden rounded-thumb bg-surface-soft shadow-render">
        {/* biome-ignore lint/performance/noImgElement: durable storage URL, not using next/image in this studio */}
        <img src={src} alt={alt} className="h-full w-full object-cover" />
      </div>
      <p className="font-sans text-[0.78rem] leading-snug text-on-surface-mid">
        {children}
      </p>
    </div>
  );
}

// The project's photo work so far: what it spent (every take, the rejected
// ones too) and what each approved frame cost on average, the number a
// business prices into the product.
function Cost({
  cost,
  mode,
}: {
  cost: ProjectCost | null;
  mode: "live" | "mock";
}) {
  return (
    <div
      data-testid="project-cost"
      className="flex flex-col gap-1 border-border-soft border-t pt-3 font-sans text-[0.8rem] text-on-surface-mid"
    >
      <span className="font-semibold text-foreground">Cost</span>
      {mode === "mock" || !cost ? (
        <span>Mock mode: nothing is paid or counted.</span>
      ) : (
        <>
          <span>
            {money(cost.spentMicros)} spent on this project ·{" "}
            {plural(cost.takes, "take")}
          </span>
          <span>
            {cost.perApprovedMicros === null
              ? "No frame approved yet."
              : `${money(cost.perApprovedMicros)} per approved frame · ${cost.approved} approved`}
          </span>
          {cost.otherMicros > 0 ? (
            <span>
              {money(cost.otherMicros)} of it went to the listing text and
              frames no longer in the deliverable.
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
