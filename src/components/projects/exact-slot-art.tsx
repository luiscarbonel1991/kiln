import { colourGridLayout } from "@/components/projects/colour-grid-layout";
import {
  LABEL_SIZE,
  LABEL_SPACING,
  sizeSpecLayout,
} from "@/components/projects/size-spec-layout";
import {
  contrastInk,
  type ExactView,
  type ProductOutline,
  type ScaleReference,
} from "@/domain/exact";
import { isRenderableUrl } from "@/lib/asset-url";
import type { PlateImage } from "@/lib/plate-href";

// Draws an exact slot from its view model: plain SVG, no image model, the same
// pixels every time. Product colours are the spec's hex values (render content);
// chrome uses the DESIGN tokens as explicit colours (a deliverable never follows
// the app's theme), so the same markup renders in the board and, through
// src/lib/svg-markup.ts and resvg, as an exported file. The viewBox follows the
// slot's aspect.
export const WIDTH = 400;

// The DESIGN light tokens (globals.css): on-surface, on-surface-mid,
// on-surface-dim, surface, surface-soft, line.
const INK = {
  foreground: "#241f18",
  mid: "#6f6657",
  dim: "#a89e8c",
  card: "#fffdf9",
  soft: "#faf5ec",
  border: "#ebe2d2",
} as const;

export function heightFor(aspect: string | undefined): number {
  const [w, h] = (aspect ?? "1:1").split(":").map(Number);
  return w && h ? Math.round((WIDTH * h) / w) : WIDTH;
}

const SERIF = { fontFamily: "var(--font-fraunces)" };
const SANS = { fontFamily: "var(--font-hanken)" };
const MONO = { fontFamily: "var(--font-jetbrains-mono)" };

// `plate` is the product's own plate image (a vector product's SVG, cropped to
// its measured outline) for the frames drawn to scale; without it they draw
// the product's outline from the spec.
export function ExactSlotArt({
  view,
  aspect,
  plate,
  ids = "",
}: {
  view: ExactView;
  aspect?: string;
  plate?: PlateImage | null;
  // Keeps the drawing's ids its own when a page shows it more than once: a
  // reference into a hidden copy draws nothing.
  ids?: string;
}) {
  const height = heightFor(aspect);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${WIDTH} ${height}`}
      className="block h-full w-full"
      role="img"
      aria-label={view.title}
    >
      {view.kind === "text-card" ? (
        <rect width={WIDTH} height={height} fill={view.background} />
      ) : (
        <rect width={WIDTH} height={height} fill={INK.card} />
      )}
      {view.kind === "colour-grid" ? (
        <ColourGrid view={view} height={height} ids={ids} />
      ) : null}
      {view.kind === "size-spec" ? (
        <SizeSpec view={view} height={height} plate={plate ?? null} />
      ) : null}
      {view.kind === "scale" ? (
        <ScaleDrawing view={view} height={height} plate={plate ?? null} />
      ) : null}
      {view.kind === "personalize" ? (
        <Personalize view={view} height={height} />
      ) : null}
      {view.kind === "text-card" ? (
        <TextCard view={view} height={height} />
      ) : null}
    </svg>
  );
}

function Title({ text, y = 58 }: { text: string; y?: number }) {
  return (
    <text
      x={WIDTH / 2}
      y={y}
      textAnchor="middle"
      fill={INK.foreground}
      style={{ ...SERIF, fontSize: 26, fontStyle: "italic" }}
    >
      {text}
    </text>
  );
}

function ColourGrid({
  view,
  height,
  ids,
}: {
  view: Extract<ExactView, { kind: "colour-grid" }>;
  height: number;
  ids: string;
}) {
  const layout = colourGridLayout({
    names: view.swatches.map((s) => s.name),
    inStock: view.swatches.map((s) => s.inStock),
    width: WIDTH,
    height,
    top: 92,
  });
  const { swatch, fontSize, lineHeight } = layout;
  return (
    <g>
      <Title text={view.title} />
      {view.swatches.map((s, i) => {
        const cell = layout.cells[i];
        // A colour with a material sample shows the material itself (its
        // photo, cropped to the square), not a flat fill.
        const sample = isRenderableUrl(s.swatchUrl) ? s.swatchUrl : null;
        const pattern = `${ids}swatch-${i}-${s.key}`;
        return (
          <g key={s.key} opacity={s.inStock ? 1 : 0.45}>
            {sample ? (
              <defs>
                <pattern
                  id={pattern}
                  patternUnits="objectBoundingBox"
                  patternContentUnits="objectBoundingBox"
                  width={1}
                  height={1}
                >
                  <image
                    href={sample}
                    width={1}
                    height={1}
                    preserveAspectRatio="xMidYMid slice"
                  />
                </pattern>
              </defs>
            ) : null}
            <rect
              x={cell.cx - swatch / 2}
              y={cell.swatchY}
              width={swatch}
              height={swatch}
              rx={Math.min(14, swatch / 5)}
              fill={sample ? `url(#${pattern})` : s.face}
              stroke={INK.border}
              strokeWidth={1}
            />
            {s.inlay ? (
              <text
                x={cell.cx}
                y={cell.swatchY + swatch / 2 + swatch * 0.1}
                textAnchor="middle"
                fill={s.inlay}
                style={{ ...SERIF, fontSize: swatch * 0.28 }}
              >
                Aa
              </text>
            ) : null}
            {cell.lines.map((line, l) => (
              <text
                key={line}
                x={cell.cx}
                y={cell.nameY + l * lineHeight}
                textAnchor="middle"
                fill={INK.foreground}
                style={{ ...SANS, fontSize, fontWeight: 600 }}
              >
                {line}
              </text>
            ))}
            {cell.stockY !== undefined ? (
              <text
                x={cell.cx}
                y={cell.stockY}
                textAnchor="middle"
                fill={INK.mid}
                style={{ ...MONO, fontSize: 10 }}
              >
                out of stock
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

const fmtSize = (n: number) =>
  Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, "");

// The product at (x, y, w, h): its plate image, or its outline in its default
// colour with the wording an example piece would carry.
function ProductShape({
  outline,
  plate,
  x,
  y,
  w,
  h,
}: {
  outline: ProductOutline;
  plate: PlateImage | null;
  x: number;
  y: number;
  w: number;
  h: number;
}) {
  if (plate) {
    // The image is scaled so its measured outline fills (x, y, w, h); the
    // nested viewport crops the drawing's margin away.
    const iw = w / plate.box.w;
    const ih = h / plate.box.h;
    return (
      <svg
        x={x}
        y={y}
        width={w}
        height={h}
        overflow="hidden"
        aria-hidden="true"
      >
        <image
          href={plate.href}
          x={-plate.box.x * iw}
          y={-plate.box.y * ih}
          width={iw}
          height={ih}
          preserveAspectRatio="none"
        />
      </svg>
    );
  }
  const ink = contrastInk(outline.face);
  const lines = outline.wording.slice(0, 3);
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const fontSize = Math.max(
    6,
    Math.min(
      (h * 0.5) / Math.max(1, lines.length),
      (w * 0.8) / (longest * 0.62),
    ),
  );
  return (
    <g>
      {outline.round ? (
        <ellipse
          cx={x + w / 2}
          cy={y + h / 2}
          rx={w / 2}
          ry={h / 2}
          fill={outline.face}
          stroke={INK.mid}
          strokeWidth={1}
        />
      ) : (
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={Math.min(w, h) * 0.08}
          fill={outline.face}
          stroke={INK.mid}
          strokeWidth={1}
        />
      )}
      {lines.map((line, i) => (
        <text
          key={line}
          x={x + w / 2}
          y={
            y +
            h / 2 +
            (i - (lines.length - 1) / 2) * fontSize * 1.15 +
            fontSize * 0.35
          }
          textAnchor="middle"
          fill={ink}
          style={{ ...SANS, fontSize, fontWeight: 600 }}
        >
          {line}
        </text>
      ))}
    </g>
  );
}

// An everyday object's silhouette, in the chrome's neutral tones.
function ReferenceShape({
  reference,
  x,
  y,
  w,
  h,
}: {
  reference: ScaleReference;
  x: number;
  y: number;
  w: number;
  h: number;
}) {
  const body = { fill: INK.soft, stroke: INK.mid };
  const detail = { fill: INK.dim, fillOpacity: 0.25 };
  switch (reference.key) {
    case "card":
      return (
        <g>
          <rect
            x={x}
            y={y}
            width={w}
            height={h}
            rx={w * 0.05}
            {...body}
            strokeWidth={1}
          />
          <rect
            x={x + w * 0.1}
            y={y + h * 0.32}
            width={w * 0.17}
            height={h * 0.24}
            rx={2}
            {...detail}
          />
          <rect
            x={x + w * 0.1}
            y={y + h * 0.72}
            width={w * 0.6}
            height={h * 0.07}
            rx={1}
            {...detail}
          />
        </g>
      );
    case "phone":
      return (
        <g>
          <rect
            x={x}
            y={y}
            width={w}
            height={h}
            rx={w * 0.16}
            {...body}
            strokeWidth={1}
          />
          <rect
            x={x + w * 0.07}
            y={y + h * 0.05}
            width={w * 0.86}
            height={h * 0.9}
            rx={w * 0.1}
            {...detail}
          />
        </g>
      );
    case "letter":
      return (
        <g>
          <path
            d={`M${x} ${y} H${x + w * 0.86} L${x + w} ${y + w * 0.14} V${y + h} H${x} Z`}
            {...body}
            strokeWidth={1}
          />
          {[0.22, 0.3, 0.38, 0.46, 0.54].map((f) => (
            <rect
              key={f}
              x={x + w * 0.12}
              y={y + h * f}
              width={w * (f === 0.54 ? 0.45 : 0.76)}
              height={Math.max(1, h * 0.012)}
              {...detail}
            />
          ))}
        </g>
      );
    case "door":
      return (
        <g>
          <rect x={x} y={y} width={w} height={h} {...body} strokeWidth={1} />
          <rect
            x={x + w * 0.14}
            y={y + h * 0.06}
            width={w * 0.72}
            height={h * 0.38}
            {...detail}
          />
          <rect
            x={x + w * 0.14}
            y={y + h * 0.5}
            width={w * 0.72}
            height={h * 0.44}
            {...detail}
          />
          <circle
            cx={x + w * 0.88}
            cy={y + h * 0.5}
            r={Math.max(2, w * 0.035)}
            fill={INK.mid}
          />
        </g>
      );
  }
}

// The product drawn to scale beside an everyday object of a similar size, on
// one baseline, with a ruler under the product in its own unit.
function ScaleDrawing({
  view,
  height,
  plate,
}: {
  view: Extract<ExactView, { kind: "scale" }>;
  height: number;
  plate: PlateImage | null;
}) {
  const { product: p, reference: r } = view;
  const gapU = Math.max(p.width, r.width) * 0.3;
  // The drawing fits between the title and the labels under it, centred
  // vertically when the width is what limits it.
  const top = 92;
  const bottom = height - 96;
  const k = Math.min(
    (WIDTH - 80) / (p.width + gapU + r.width),
    (bottom - top) / Math.max(p.height, r.height),
  );
  const baseline = top + (bottom - top + Math.max(p.height, r.height) * k) / 2;
  const x0 = (WIDTH - (p.width + gapU + r.width) * k) / 2;
  const px = x0;
  const rx = x0 + (p.width + gapU) * k;
  // Ruler under the product: whole units (cm for a product in mm), at most
  // about ten ticks.
  const metric = p.unit === "mm";
  const unitLen = metric ? 10 : 1;
  const steps = metric ? [1, 2, 5, 10, 20, 50] : [1, 2, 6, 12];
  const span = Math.ceil(p.width / unitLen);
  const step = steps.find((s) => span / s <= 10) ?? steps[steps.length - 1];
  const ticks = Array.from(
    { length: Math.floor(span / step) + 1 },
    (_unused, i) => i * step,
  );
  const rulerY = baseline + 12;
  return (
    <g>
      <Title text={view.title} />
      <ProductShape
        outline={p}
        plate={plate}
        x={px}
        y={baseline - p.height * k}
        w={p.width * k}
        h={p.height * k}
      />
      <ReferenceShape
        reference={r}
        x={rx}
        y={baseline - r.height * k}
        w={r.width * k}
        h={r.height * k}
      />
      <line
        x1={x0 - 10}
        x2={WIDTH - x0 + 10}
        y1={baseline}
        y2={baseline}
        stroke={INK.dim}
        strokeWidth={1}
      />
      <line
        x1={px}
        x2={px + span * unitLen * k}
        y1={rulerY}
        y2={rulerY}
        stroke={INK.foreground}
        strokeWidth={1}
      />
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={px + t * unitLen * k}
            x2={px + t * unitLen * k}
            y1={rulerY}
            y2={rulerY + 6}
            stroke={INK.foreground}
            strokeWidth={1}
          />
          <text
            x={px + t * unitLen * k}
            y={rulerY + 17}
            textAnchor="middle"
            fill={INK.mid}
            style={{ ...MONO, fontSize: 9 }}
          >
            {t}
          </text>
        </g>
      ))}
      <text
        x={px + span * unitLen * k + 6}
        y={rulerY + 4}
        fill={INK.mid}
        style={{ ...MONO, fontSize: 9 }}
      >
        {metric ? "cm" : "in"}
      </text>
      <text
        x={px + (p.width * k) / 2}
        y={rulerY + 44}
        textAnchor="middle"
        fill={INK.foreground}
        style={{ ...MONO, fontSize: 11 }}
      >
        {fmtSize(p.width)} x {fmtSize(p.height)} {p.unit}
      </text>
      <text
        x={rx + (r.width * k) / 2}
        y={rulerY + 44}
        textAnchor="middle"
        fill={INK.mid}
        style={{ ...SANS, fontSize: 11 }}
      >
        {r.name}
      </text>
      <text
        x={rx + (r.width * k) / 2}
        y={rulerY + 58}
        textAnchor="middle"
        fill={INK.dim}
        style={{ ...MONO, fontSize: 9 }}
      >
        {fmtSize(r.width)} x {fmtSize(r.height)} {p.unit}
      </text>
    </g>
  );
}

function SizeSpec({
  view,
  height,
  plate,
}: {
  view: Extract<ExactView, { kind: "size-spec" }>;
  height: number;
  plate: PlateImage | null;
}) {
  const fmt = (n: number) => String(Number(n.toFixed(2)));
  const heightLabel = `${fmt(view.height)} ${view.unit}`;
  const layout = sizeSpecLayout({
    width: WIDTH,
    height,
    product: { width: view.width, height: view.height },
    heightLabel,
    facts: view.facts,
    depth: view.depth !== undefined,
  });
  const { x, y, w, h } = layout.box;
  return (
    <g>
      <Title text={view.title} />
      <ProductShape
        outline={view.product}
        plate={plate}
        x={x}
        y={y}
        w={w}
        h={h}
      />
      <line
        x1={x}
        x2={x + w}
        y1={y + h + 18}
        y2={y + h + 18}
        stroke={INK.mid}
        strokeWidth={1}
      />
      <text
        x={x + w / 2}
        y={y + h + 36}
        textAnchor="middle"
        fill={INK.foreground}
        style={{ ...MONO, fontSize: 12 }}
      >
        {fmt(view.width)} {view.unit}
        {view.overall ? " overall" : ""}
      </text>
      <line
        x1={x + w + 18}
        x2={x + w + 18}
        y1={y}
        y2={y + h}
        stroke={INK.mid}
        strokeWidth={1}
      />
      <text
        x={x + w + 26}
        y={y + h / 2 + 4}
        fill={INK.foreground}
        style={{ ...MONO, fontSize: 12 }}
      >
        {heightLabel}
      </text>
      {layout.rows.map((row) => (
        <g key={`${row.label.join(" ")}-${row.y}`}>
          {row.label.map((line, i) => (
            <text
              key={line}
              x={layout.labelX}
              y={row.y + i * layout.lineHeight}
              fill={INK.dim}
              style={{
                ...SANS,
                fontSize: LABEL_SIZE,
                fontWeight: 700,
                letterSpacing: LABEL_SPACING,
              }}
            >
              {line}
            </text>
          ))}
          {row.value.map((line, i) => (
            <text
              key={line}
              x={layout.valueX}
              y={row.y + i * layout.lineHeight}
              fill={INK.foreground}
              style={{ ...SANS, fontSize: layout.fontSize }}
            >
              {line}
            </text>
          ))}
        </g>
      ))}
      {view.depth ? (
        <text
          x={WIDTH / 2}
          y={height - 24}
          textAnchor="middle"
          fill={INK.mid}
          style={{ ...MONO, fontSize: 11 }}
        >
          {fmt(view.depth)} {view.unit} thick
        </text>
      ) : null}
    </g>
  );
}

function Personalize({
  view,
  height,
}: {
  view: Extract<ExactView, { kind: "personalize" }>;
  height: number;
}) {
  const top = 110;
  const step = Math.min(
    96,
    (height - top - 30) / Math.max(1, view.lines.length),
  );
  return (
    <g>
      <Title text={view.title} />
      {view.lines.map((line, i) => {
        const y = top + i * step;
        return (
          <g key={line.label}>
            <text
              x={56}
              y={y}
              fill={INK.dim}
              style={{
                ...SANS,
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 1,
              }}
            >
              {`${i + 1}. ${line.label.toUpperCase()}${line.required ? "" : " (OPTIONAL)"}`}
            </text>
            <rect
              x={56}
              y={y + 10}
              width={WIDTH - 112}
              height={40}
              rx={13}
              fill={INK.soft}
              stroke={INK.border}
              strokeWidth={1}
            />
            <text
              x={72}
              y={y + 36}
              fill={INK.foreground}
              style={{ ...SERIF, fontSize: 18 }}
            >
              {line.example ?? ""}
            </text>
            {line.maxChars ? (
              <text
                x={WIDTH - 72}
                y={y + 36}
                textAnchor="end"
                fill={INK.mid}
                style={{ ...MONO, fontSize: 11 }}
              >
                max {line.maxChars}
              </text>
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

function TextCard({
  view,
  height,
}: {
  view: Extract<ExactView, { kind: "text-card" }>;
  height: number;
}) {
  return (
    <g>
      <text
        x={WIDTH / 2}
        y={height / 2}
        textAnchor="middle"
        fill={view.ink}
        style={{ ...SERIF, fontSize: 34, fontStyle: "italic" }}
      >
        {view.title}
      </text>
      <text
        x={WIDTH / 2}
        y={height / 2 + 34}
        textAnchor="middle"
        fill={view.ink}
        style={{ ...SANS, fontSize: 12, fontWeight: 700, letterSpacing: 3 }}
      >
        {view.subtitle.toUpperCase()}
      </text>
    </g>
  );
}
