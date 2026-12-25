import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GenerationCard } from "@/components/studio/generation-card";
import type { MasterAsset } from "@/domain/master-asset";
import { MOCK_FOLDER, MOCK_MARK } from "@/domain/mock-take";
import { planProject } from "@/domain/plan";
import { Product } from "@/domain/product";
import { neutralUnderstanding } from "@/domain/understanding";
import { slotCards } from "@/lib/project-start";
import { CATALOG } from "@/lib/recipes";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/studio",
  useSearchParams: () => new URLSearchParams(),
}));

const product = Product.parse({
  id: "pkg:PL-01",
  sku: "PL-01",
  name: "Hallway piece",
  family: "Home",
  dimensions: { w: 5, h: 3, d: 0.25, unit: "in" },
  shape: "rounded rectangle",
  material: "birch plywood",
  treatment: "engraved",
  colours: [{ key: "birch", name: "Birch", face: "#E3C9A0" }],
  defaultColour: "birch",
  typography: { family: "Fraunces" },
  source: { kind: "photo", assetUrl: "https://storage.test/piece.png" },
});
const master: MasterAsset = {
  id: "m-1",
  origin: "product",
  sourcePrompt: null,
  assetUrl: "https://storage.test/piece.png",
  mime: "image/png",
};
const plan = planProject({
  product,
  type: "listing-kit",
  destinationIds: ["etsy"],
  catalog: CATALOG,
});
const [card] = slotCards(plan, master, product);

const draw = (output: string) =>
  renderToStaticMarkup(
    createElement(GenerationCard, {
      card: { ...card, status: "done", outputs: [output], renderSeed: 1 },
      master,
      understanding: neutralUnderstanding(["#E3C9A0"]),
    } as unknown as Parameters<typeof GenerationCard>[0]),
  );

// A studio card has no job to read: its take is known by where it is stored.
describe("a studio card's take", () => {
  it("is marked when a mock run stored it, and not otherwise", () => {
    expect(draw(`https://storage.test/${MOCK_FOLDER}/a.png`)).toContain(
      MOCK_MARK,
    );
    expect(draw("https://storage.test/cards/a.png")).not.toContain(MOCK_MARK);
  });
});
