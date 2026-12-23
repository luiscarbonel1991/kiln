import { describe, expect, it } from "vitest";
import { studioPlace } from "@/lib/studio-place";

const destinations = [
  { destinationId: "etsy", slots: [{ key: "hero" }, { key: "in-use" }] },
  { destinationId: "instagram", slots: [{ key: "hook" }] },
];

describe("where a project's address opens it", () => {
  it("opens the destination, the part and the frame it names", () => {
    expect(
      studioPlace(
        { destination: "etsy", tab: "text", frame: "in-use" },
        destinations,
      ),
    ).toEqual({ destination: "etsy", tab: "text", frame: "in-use" });
  });

  it("with nothing named, opens the first destination's frames", () => {
    expect(studioPlace({}, destinations)).toEqual({
      destination: "etsy",
      tab: "frames",
      frame: null,
    });
  });

  it("an unknown destination, part or frame is left out, never refused", () => {
    expect(
      studioPlace({ destination: "nowhere", tab: "text" }, destinations),
    ).toEqual({ destination: "etsy", tab: "frames", frame: null });
    expect(
      studioPlace(
        { destination: "instagram", tab: ["a", "b"], frame: "hero" },
        destinations,
      ),
    ).toEqual({ destination: "instagram", tab: "frames", frame: null });
  });
});
