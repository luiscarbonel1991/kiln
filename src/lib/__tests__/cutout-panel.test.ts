import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The cut-out panel, read from its source: how the product is drawn (the
// photo's own <img> behind a mask, never a picture made from the two), what
// its controls are called, and what the page hands it.
const root = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const PANEL = "src/components/projects/cutout-panel.tsx";
const WORDS = "src/lib/cutout-words.ts";
const EDITOR = "src/components/projects/product-edit-page.tsx";
const PAGE = "src/app/products/[id]/page.tsx";

// Comments say what the code does not do; only the code is read.
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("the cut-out panel", () => {
  it("the panel draws the photo's own img through a luminance mask, and makes no image of its own", () => {
    const panel = code(PANEL);
    expect(panel).toContain('"use client"');
    // An <img> of the photo; the mask is CSS on it.
    expect(panel).toMatch(/<img\b/);
    expect(panel).toContain("photoUrl");
    expect(panel).toMatch(/maskImage|mask-image/);
    expect(panel).toMatch(/WebkitMaskImage|-webkit-mask-image/);
    expect(panel).toMatch(/maskMode|mask-mode/);
    expect(panel).toContain("luminance");
    expect(panel).toMatch(/maskSize|mask-size/);
    expect(panel).toMatch(/maskRepeat|mask-repeat/);
    expect(panel).toContain("no-repeat");
    // Nothing that could compose or export a picture in the browser.
    expect(panel).not.toMatch(
      /canvas|toDataURL|toBlob|createImageBitmap|getContext|OffscreenCanvas|createObjectURL/i,
    );
    // The mask is read once across origins before the cut-out shows.
    expect(panel).toMatch(/crossOrigin\s*=\s*["']anonymous["']/);
  });

  it("when storage does not let the page read the mask, it says so and whom to ask", () => {
    const said = (code(PANEL) + code(WORDS)).replace(/\s+/g, " ");
    expect(said).toContain(
      "This Kiln's storage does not let the page read the mask. Ask whoever runs it to allow this address in the storage's CORS rules.",
    );
  });

  it("its three buttons have their test ids", () => {
    const panel = code(PANEL);
    const both = panel + code(WORDS);
    expect(panel).toContain('data-testid="cutout-panel"');
    for (const id of ["cutout-start", "cutout-retry", "cutout-toggle"]) {
      expect(both, id).toContain(`"${id}"`);
    }
    for (const words of [
      "Cut out the product",
      "Try again",
      "Show the photo",
      "Show the cut-out",
    ]) {
      expect(both, words).toContain(words);
    }
    // The project's own button, full width on a phone.
    expect(panel).toMatch(/from "@\/components\/ui\/button"/);
    expect(panel).toMatch(/w-full sm:w-auto/);
    // Waiting is announced, not only spun.
    expect(panel).toMatch(/<output[^>]*aria-live="polite"/);
  });

  it("it sits in the forms' frame, in tokens, at most 320 px tall", () => {
    const panel = code(PANEL);
    expect(panel).toContain(
      "rounded-render border border-border-soft bg-card p-3",
    );
    expect(panel).toContain("max-h-80");
    expect(panel).toContain("object-contain");
    expect(panel).toContain("bg-background");
    expect(panel).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("a link can land on it, clear of the page's header", () => {
    const holder = [code(PANEL), code(EDITOR)].find((source) =>
      source.includes('id="cutout"'),
    );
    const tag = holder?.match(/<[A-Za-z]+\b[^>]*\bid="cutout"[^>]*>/)?.[0];
    expect(tag).toMatch(/\bscroll-mt-/);
  });

  it("it asks through the action and polls its own route, never the database", () => {
    const panel = code(PANEL);
    expect(panel).toMatch(/cutOutPhotoAction\(/);
    expect(panel).toMatch(/\/api\/products\/\$\{[^}]+\}\/cutout/);
    expect(panel).toContain("router.refresh()");
    expect(panel).not.toMatch(
      /@\/server\/|@\/lib\/db|localStorage|sessionStorage/,
    );
  });

  it("the page hands the panel the server's view and nothing of the row", () => {
    const page = code(PAGE);
    expect(page).toMatch(/from "@\/server\/cutout-view"/);
    expect(page).toMatch(/productCutout\(maker,\s*(product\.)?id\)/);
    expect(page).toMatch(/\bcutout=\{/);
    // The row itself, its lease and the queue stay on the server.
    expect(page).not.toMatch(
      /cutout-repository|cutoutOf|photoCutout|leaseToken|queueCutout|cutout-worker/,
    );
    // What the editor already got is unchanged.
    expect(page).toContain("form={formFromProduct(product)}");

    const editor = code(EDITOR);
    expect(editor).toMatch(/cutout:\s*CutoutView \| null/);
    expect(editor).toMatch(/<CutoutPanel\b/);
    expect(editor).toMatch(/from "@\/lib\/cutout-words"/);
  });

  it("a product with no photo gets no panel, and owner and member the same one", () => {
    const editor = code(EDITOR);
    // The panel hangs on the view alone: no view, no panel; no role decides.
    expect(editor).toMatch(/cutout\s*(&&|\?|!== null|\?\s*\()/);
    expect(code(PANEL)).not.toMatch(/\b(role|owner|member)\b/i);
  });
});
