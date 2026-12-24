import { describe, expect, it } from "vitest";
import { askHref, frameHref, withoutAsk } from "@/lib/ask-frame";

describe("the way to a frame", () => {
  it("opens it beside the chat, alone, or with a question about it", () => {
    expect(frameHref("p1", "etsy.hero")).toBe(
      "/projects/p1?destination=etsy&frame=hero&chat=1",
    );
    expect(frameHref("p1", "etsy.hero", { chat: false })).toBe(
      "/projects/p1?destination=etsy&frame=hero",
    );
    expect(askHref("p1", "etsy.in-use")).toBe(
      "/projects/p1?destination=etsy&frame=in-use&chat=1&ask=etsy.in-use",
    );
  });

  it("forgets the question once it is asked, and nothing else", () => {
    expect(withoutAsk(`http://kiln.local${askHref("p1", "etsy.hero")}`)).toBe(
      frameHref("p1", "etsy.hero"),
    );
  });
});
