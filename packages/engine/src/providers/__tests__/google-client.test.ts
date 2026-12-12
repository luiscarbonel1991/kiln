import { describe, expect, it, vi } from "vitest";

const constructed: unknown[] = [];

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    constructor(options: unknown) {
      constructed.push(options);
    }
  },
}));
vi.mock("../../env", () => ({
  env: { KILN_PROVIDERS: "live", GOOGLE_API_KEY: "k" },
}));

const { getGenAI } = await import("@/providers/google/client");

describe("google client", () => {
  // No retryOptions, so the SDK never repeats a paid request; v1beta, where
  // Omni and Nano Banana 3's background are served (SDK 3 defaults to v1).
  it("sets no retryOptions and calls the Gemini API's v1beta", () => {
    getGenAI();
    expect(constructed).toEqual([{ apiKey: "k", apiVersion: "v1beta" }]);
  });
});
