import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as icons from "@/components/ui/icons";

// DESIGN.md, Icons: an icon stands where a word does not fit, never beside a
// word that says the same, and every one comes from components/ui/icons.
const root = join(import.meta.dirname, "..", "..");
const HOME = "components/ui/icons.tsx";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" ? [] : sources(path);
    }
    return /\.tsx?$/.test(path) ? [path] : [];
  });
}

const CONTROLS = new Set([
  "button",
  "Button",
  "a",
  "Link",
  "FilePick",
  "label",
  "summary",
  "DropdownMenu.Item",
  "ToggleGroup.Item",
]);
// The one large empty place a file is dropped on carries a mark.
const DROP_ZONE = "components/studio/upload-dropzone.tsx";
// These say what the words do not: work under way, that the control opens
// something in place, or that it leaves Kiln.
const BESIDE_WORDS =
  /^(Spinner|Caret(Down|Up|Left|Right)Icon|ArrowUpRightIcon)$/;

const isIcon = (tag: string) => tag in icons;
const tagOf = (node: ts.JsxElement | ts.JsxSelfClosingElement) =>
  (ts.isJsxElement(node) ? node.openingElement : node).tagName.getText();

// Whether a value a control shows is words: any but markup, null, a space or
// a choice between those.
function isWords(value: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(value)) return isWords(value.expression);
  if (ts.isConditionalExpression(value)) {
    return isWords(value.whenTrue) || isWords(value.whenFalse);
  }
  if (ts.isBinaryExpression(value)) return isWords(value.right);
  if (ts.isStringLiteral(value)) return /\S/.test(value.text);
  return !(
    value.kind === ts.SyntaxKind.NullKeyword ||
    ts.isJsxElement(value) ||
    ts.isJsxSelfClosingElement(value) ||
    ts.isJsxFragment(value)
  );
}

// What a control draws: whether it has words, and its icons, but for those
// that leave the screen where the words come in ("sm:hidden") and those with
// a name of their own (a heart that means "favourites" beside a count).
function drawnIn(control: ts.JsxElement) {
  let words = false;
  const beside: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node)) return;
    if (ts.isJsxText(node) && /[\p{L}\p{N}]/u.test(node.text)) words = true;
    if (ts.isJsxExpression(node) && node.expression) {
      words ||= isWords(node.expression);
    }
    if (
      ts.isJsxSelfClosingElement(node) &&
      isIcon(tagOf(node)) &&
      !/[\w\]]:hidden|aria-label=/.test(node.getText())
    ) {
      beside.push(tagOf(node));
    }
    ts.forEachChild(node, visit);
  };
  control.children.forEach(visit);
  return { words, beside };
}

function doubled(source: string, name: string): string[] {
  const file = ts.createSourceFile(
    name,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && CONTROLS.has(tagOf(node))) {
      const { words, beside } = drawnIn(node);
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const icon of beside) {
        if (words && !BESIDE_WORDS.test(icon)) {
          found.push(`${name}:${line} ${icon}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("icons", () => {
  const files = sources(root).map((path) => ({
    name: relative(root, path),
    text: readFileSync(path, "utf8"),
  }));

  it("come from one file", () => {
    const elsewhere = files.filter(
      (f) =>
        f.name !== HOME &&
        /from "(lucide-react|@phosphor-icons\/|@radix-ui\/react-icons|react-icons)/.test(
          f.text,
        ),
    );
    expect(elsewhere.map((f) => f.name)).toEqual([]);
  });

  it("never stand beside a control's words", () => {
    const others = files.filter((f) => f.name !== DROP_ZONE);
    expect(others.flatMap((f) => doubled(f.text, f.name))).toEqual([]);
  });

  it("are never typed as a character", () => {
    const mark =
      /[↗↘✓✔✕✖✗★✨⚠]|label: "[←↑↓→]"|[←↑↓→]\s*<\/(?:a|Link|button|Button)>/gu;
    const typed = files
      .filter((f) => f.name.endsWith(".tsx"))
      .flatMap((f) =>
        [...f.text.matchAll(mark)].map(
          (m) => `${f.name}:${f.text.slice(0, m.index).split("\n").length}`,
        ),
      );
    expect(typed).toEqual([]);
  });

  it("the check sees an icon beside words, and lets the others by", () => {
    const read = (jsx: string) => doubled(`const x = ${jsx};`, "x.tsx");
    expect(read("<Button><PlusIcon /> Add</Button>")).toEqual([
      "x.tsx:1 PlusIcon",
    ]);
    expect(
      read("<Button>{busy ? null : <PlusIcon />}{label}</Button>"),
    ).toEqual(["x.tsx:1 PlusIcon"]);
    expect(read('<Button aria-label="Add"><PlusIcon /></Button>')).toEqual([]);
    expect(read("<Button>{busy ? <Spinner /> : null} Save</Button>")).toEqual(
      [],
    );
    expect(read("<a>Supplier page <ArrowUpRightIcon /></a>")).toEqual([]);
    expect(
      read('<Link><PlusIcon className="sm:hidden" /><span>New</span></Link>'),
    ).toEqual([]);
  });

  it("are silent to a screen reader unless they are given a name", () => {
    const plain = renderToStaticMarkup(createElement(icons.XIcon));
    expect(plain).toContain('aria-hidden="true"');
    const named = renderToStaticMarkup(
      createElement(icons.HeartIcon, { "aria-label": "Favourites" }),
    );
    expect(named).toContain('role="img"');
    expect(named).not.toContain("aria-hidden");
    expect(renderToStaticMarkup(createElement(icons.Spinner))).toMatch(
      /aria-hidden="true".*animate-spin|animate-spin.*aria-hidden="true"/,
    );
  });
});
