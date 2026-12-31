import { contrastInk, sizeComparison } from "@/domain/exact";
import {
  colourOf,
  dimensionsLabel,
  type Product,
  reliefLabel,
} from "@/domain/product";
import { knobText, type SceneKnobs } from "@/domain/scene-knobs";
import type { BaseUnderstanding } from "@/domain/understanding";
import type { VariantDirection } from "@/domain/variant-direction";

// The art direction of each scene slot, from data (no ArtDirector call): the
// slot's own scene / composition / lighting when its shot list writes them,
// else the list's defaults leaning toward the slot's purpose. `{use}` in a
// scene takes the product's places of use in order — the first slot that asks
// gets the most typical place, the next one the second, and so on — so in-use
// and lifestyle shots land where buyers really use the product. Those scenes
// also carry the product's cues (sceneCues): in a real place a model draws
// the product too big, too small to read, or lost against its wall.
// `{surface}` (the close looks) takes how the product's treatment must show:
// raised elements from a low angle that reveals their side walls, an
// engraving flush with the face. A slot's knobs (scene-knobs.ts) add their
// clauses: the camera before the composition and the distance after it, the
// light in place of the slot's lighting with the shadow after, the props after
// the scene.

export interface SceneSlot {
  label: string;
  purpose: string;
  scene?: string;
  composition?: string;
  lighting?: string;
  // The stops the slot applies (its defaults, the product's pick, the maker's).
  knobs?: SceneKnobs;
  // Its own place of use (the maker's), instead of the product's next one.
  place?: string;
}

export interface SceneDefaults {
  scene?: string;
  composition?: string;
}

// Where a `{use}` scene goes when the product names no place of use.
export const GENERIC_USE = "the place a customer actually uses it";

// Where `{surface}` goes when no product is known (a photo project).
export const GENERIC_SURFACE = "the surface's texture and edges in focus";

const USE = "{use}";
const SURFACE = "{surface}";

// What the product adds to its scenes' direction: the cues of a scene set in
// a place of use, and how a close look shows its surface.
export interface ProductSceneCues {
  inPlace(place: string, knobs?: SceneKnobs): string[];
  surface: string;
}

// "Show it gift-ready." -> "show it gift-ready": a purpose read inside a
// sentence. Only the first letter is lowered, so names ("Etsy") keep their case.
export function inSentence(text: string): string {
  const trimmed = text.trim().replace(/[.\s]+$/, "");
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

// Everyday objects a place of use often names, with a typical size (inches,
// width x height), so a scene can size the product against what is really
// beside it. Matched in the place's words, the longest name first ("video
// doorbell" before "door").
const PLACE_OBJECTS: {
  names: string[];
  label: string;
  w: number;
  h: number;
}[] = [
  { names: ["front door", "door"], label: "door", w: 36, h: 80 },
  { names: ["video doorbell"], label: "video doorbell", w: 2.4, h: 5 },
  { names: ["doorbell"], label: "doorbell", w: 1.5, h: 3 },
  { names: ["doorknob", "door knob"], label: "doorknob", w: 2.5, h: 2.5 },
  { names: ["light switch"], label: "light switch", w: 2.75, h: 4.5 },
  { names: ["window"], label: "window", w: 36, h: 48 },
  { names: ["mug", "cup"], label: "mug", w: 3.5, h: 4 },
  { names: ["wine glass"], label: "wine glass", w: 3.5, h: 8 },
  { names: ["book", "books"], label: "book", w: 6, h: 9 },
  { names: ["laptop"], label: "laptop", w: 12, h: 8.5 },
  { names: ["phone", "smartphone"], label: "phone", w: 2.8, h: 5.8 },
  { names: ["picture frame"], label: "picture frame", w: 8, h: 10 },
  { names: ["candle"], label: "candle", w: 3, h: 4 },
  { names: ["vase"], label: "vase", w: 6, h: 10 },
  { names: ["armchair"], label: "armchair", w: 32, h: 36 },
  { names: ["sofa", "couch"], label: "sofa", w: 84, h: 34 },
  { names: ["coffee table"], label: "coffee table", w: 40, h: 18 },
  { names: ["dining table"], label: "dining table", w: 72, h: 30 },
  { names: ["nightstand"], label: "nightstand", w: 20, h: 24 },
];

// The objects a place names, in the order they appear (at most two).
export function placeObjects(
  place: string,
): { label: string; w: number; h: number }[] {
  const text = place.toLowerCase();
  const names = PLACE_OBJECTS.flatMap((o) =>
    o.names.map((name) => ({ name, object: o })),
  ).sort((a, b) => b.name.length - a.name.length);
  const taken: [number, number][] = [];
  const found: { at: number; object: (typeof PLACE_OBJECTS)[number] }[] = [];
  for (const { name, object } of names) {
    const match = new RegExp(`\\b${name}\\b`).exec(text);
    if (!match) continue;
    const span: [number, number] = [match.index, match.index + name.length];
    if (taken.some(([a, b]) => span[0] < b && a < span[1])) continue;
    if (found.some((f) => f.object === object)) continue;
    taken.push(span);
    found.push({ at: match.index, object });
  }
  return found
    .sort((a, b) => a.at - b.at)
    .slice(0, 2)
    .map(({ object: { label, w, h } }) => ({ label, w, h }));
}

// "about 1/7 as wide as the door", "about twice as wide as the video doorbell".
function widthAgainst(
  productWidthIn: number,
  object: { label: string; w: number },
) {
  const r = productWidthIn / object.w;
  if (r >= 0.85 && r <= 1.15) return `about as wide as the ${object.label}`;
  if (r < 0.85) {
    const n = Math.round(1 / r);
    if (n < 2) return `a little narrower than the ${object.label}`;
    if (n > 30) return `tiny beside the ${object.label}`;
    return `about 1/${n} as wide as the ${object.label}`;
  }
  const k = Math.round(r * 2) / 2;
  return k === 2
    ? `about twice as wide as the ${object.label}`
    : `about ${k} times as wide as the ${object.label}`;
}

const SIZE_CUE = "the product true to its real size";

// The size a scene's prompt asked for, as sceneCues wrote it ("2.65 x 2.65
// in, about 1/5 as wide as the locker door"), or null when it asked none: the
// one thing a take's check says but cannot measure.
export function sizeCueIn(prompt: string): string | null {
  const at = prompt.indexOf(SIZE_CUE);
  if (at === -1) return null;
  const rest = prompt.slice(at + SIZE_CUE.length);
  if (rest.startsWith(": ")) {
    const end = rest.indexOf(";");
    return rest.slice(2, end === -1 ? undefined : end).trim() || null;
  }
  if (rest.startsWith(" (")) {
    const end = rest.indexOf(")");
    return end === -1 ? null : rest.slice(2, end).trim() || null;
  }
  return null;
}

// What a scene in a real place must keep true of this product: its size
// against the objects its place names (else the nearest everyday reference,
// as in the exact scale frame), never enlarged to fill the frame (the frame
// comes closer instead, so its text reads), and a background its face stands
// out from. A wide shot keeps the product true to size without asking to
// frame closer.
export function sceneCues(
  product: Product,
  place = "",
  knobs: SceneKnobs = {},
): string[] {
  const dims = product.dimensions;
  const widthIn = dims.unit === "mm" ? dims.w / 25.4 : dims.w;
  const objects = placeObjects(place);
  let size: string;
  if (objects.length > 0) {
    size = `${SIZE_CUE}: ${dimensionsLabel(dims)}, ${objects.map((o) => widthAgainst(widthIn, o)).join(" and ")}`;
  } else {
    size = `${SIZE_CUE} (${dimensionsLabel(dims)}, ${sizeComparison(dims).words}) against every object around it`;
  }
  const dark =
    contrastInk(colourOf(product, product.defaultColour).face) === "#ffffff";
  return [
    size,
    knobs.distance === "wide"
      ? "never enlarged beyond its real size, even in a wider shot, its design still recognizable"
      : "never enlarged beyond its real size: frame closer to it instead, so its text and design still read",
    dark
      ? "its dark face set against a lighter background, so it stands out"
      : "its light face set against a darker background, so it stands out",
    // Loose letters on a door came back on a panel (DOGFOOD #85).
    ...(product.treatment === "letters"
      ? [
          "each letter and digit a separate piece fixed straight on the surface, nothing behind or between them",
        ]
      : []),
    // The objects named for scale invite their brands and labels.
    "everything around it plain and unbranded",
    // A polished counter mirrored a plate's wording (DOGFOOD #46).
    ...(product.wording.some((w) => w.example?.trim())
      ? [
          "the surfaces around it matte or honed, nothing glossy that mirrors its lettering",
        ]
      : []),
  ];
}

// How a close look must show the product's surface for its treatment to
// read: a frontal plate cannot show relief, so the camera has to.
export function surfaceCue(product: Product): string {
  switch (product.treatment) {
    case "raised":
      return "seen at a low raking angle across the face so the raised elements' side walls and short shadows show";
    case "engraved":
      return "seen nearly straight on, the engraving flush with the face, its textured cut surface catching the light";
    case "inlaid":
      return "seen nearly straight on, the inlay flush with the face";
    case "printed":
      return "seen nearly straight on, the print flat on the face";
    case "cut":
      return "the cut edges sharp and in focus";
    case "reveal":
      return "seen at a slight angle, so the cut walls of the top layer show and the base colour lies at the bottom of every mark";
    case "letters":
      return "seen at a slight angle, so each piece's edges and its short shadow on the surface show";
  }
}

export function productSceneCues(product: Product): ProductSceneCues {
  return {
    inPlace: (place, knobs) => sceneCues(product, place, knobs),
    surface: surfaceCue(product),
  };
}

// The place each scene stands in, or null for one that stands in none. A
// setting (the hero's backdrop or its place) in its place stands at the first
// place of use, which it does not take from the slots that follow: in-use
// keeps the most typical place too. A slot's own place takes none of the
// product's places either. Every other `{use}` scene takes the next one.
export function scenePlaces(
  slots: SceneSlot[],
  useContexts: string[],
): (string | null)[] {
  const places = useContexts.map((c) => c.trim()).filter(Boolean);
  let next = 0;
  const place = () =>
    places.length > 0 ? places[next++ % places.length] : GENERIC_USE;
  return slots.map((slot) => {
    const setting = knobText(slot.knobs ?? {}).setting;
    const own = slot.place?.trim() || null;
    if (setting) {
      return setting.includes(USE) ? (own ?? places[0] ?? GENERIC_USE) : null;
    }
    return slot.scene?.includes(USE) ? (own ?? place()) : null;
  });
}

// Which side of the marker is which: "15 x 10 in" alone came back upright. A
// side within a twentieth of the other reads as square.
function markerSides(d: Product["dimensions"]): string {
  const side = (n: number) => `${Number(n.toFixed(2))} ${d.unit}`;
  const times = (n: number) => Number(n.toFixed(1));
  const r = d.w / d.h;
  // Never "lying" or "standing": a table's marker would be laid flat on it.
  const lies =
    r > 1.05
      ? `its long side running left to right, its width ${times(r)} times its height`
      : r < 1 / 1.05
        ? `its long side running up and down, its height ${times(1 / r)} times its width`
        : "as wide as it is tall";
  return `(${side(d.w)} wide and ${side(d.h)} tall, ${lies})`;
}

// What a setting (the place alone) writes where the product's cues go: one
// blank marker of the product's shape and real size, in a colour nothing else
// in the place has, facing the camera where the product goes, sized against
// what the place names. Nothing of the product's name, wording, colours or
// material: those would invite the product itself.
export function markerSceneCues(product: Product): ProductSceneCues {
  const dims = product.dimensions;
  const widthIn = dims.unit === "mm" ? dims.w / 25.4 : dims.w;
  const thick =
    dims.d !== undefined ? `, ${reliefLabel(dims.d, dims.unit)} thick` : "";
  return {
    inPlace: (place, knobs) => {
      const objects = placeObjects(place);
      // Seen from above, its sides cannot run along the picture's.
      const level = knobs?.camera !== "above" && knobs?.camera !== "overhead";
      return [
        `one plain, blank, flat ${product.shape} piece in solid matte magenta, ${dimensionsLabel(dims)} ${markerSides(dims)}${thick}, set or mounted where the product goes and facing the camera squarely${level ? ", its edges parallel to the picture's" : ""}, completely blank: no text, no symbol, no screws`,
        objects.length > 0
          ? `its size ${objects.map((o) => widthAgainst(widthIn, o)).join(" and ")}`
          : `its size (${sizeComparison(dims).words}) against every object around it`,
        "everything around it plain and unbranded",
      ];
    },
    surface: "the marker's flat face square to the camera",
  };
}

export function sceneVariants(
  slots: SceneSlot[],
  defaults: SceneDefaults,
  understanding: BaseUnderstanding,
  useContexts: string[],
  cues?: ProductSceneCues,
): VariantDirection[] {
  const wheres = scenePlaces(slots, useContexts);
  const baseScene = defaults.scene ?? "soft neutral sweep";
  const surface = (text: string) =>
    text.replaceAll(SURFACE, cues?.surface ?? GENERIC_SURFACE);
  const clauses = (...parts: (string | undefined)[]) =>
    parts.filter(Boolean).join(", ");
  return slots.map((slot, i) => {
    const knob = knobText(slot.knobs ?? {});
    // A setting (the hero's backdrop or its place) replaces the slot's scene.
    const setting = knob.setting;
    const where = wheres[i];
    const scene = setting
      ? setting.replaceAll(USE, where ?? GENERIC_USE)
      : slot.scene
        ? where
          ? slot.scene.replaceAll(USE, where)
          : slot.scene
        : `${baseScene} — ${inSentence(slot.purpose)}`;
    const composition = clauses(
      knob.camera,
      surface(
        slot.composition ?? defaults.composition ?? understanding.composition,
      ),
      knob.distance,
    );
    return {
      direction: slot.label,
      scene: clauses(surface(scene), knob.props),
      composition:
        where && cues
          ? [composition, ...cues.inPlace(where, slot.knobs)].join("; ")
          : composition,
      lighting: clauses(
        knob.light ?? slot.lighting ?? understanding.lighting,
        knob.shadow,
      ),
    };
  });
}
