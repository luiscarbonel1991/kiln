import { describe, expect, it } from "vitest";
import { buildAuth, secureCookies } from "@/server/auth";

// What Kiln states for sign-in, read twice: from its own rule, and from what
// Better Auth ends up with (its context), so an option the library renames or
// stops reading turns these red. No database: the context is built without a
// query.

const http = "http://kiln.example.com";
const https = "https://kiln.example.com";

const cells = [
  {
    name: "production with no address is secure",
    nodeEnv: "production",
    url: undefined,
    secure: true,
  },
  {
    name: "production at an http address is not",
    nodeEnv: "production",
    url: http,
    secure: false,
  },
  {
    name: "production at an https address is",
    nodeEnv: "production",
    url: https,
    secure: true,
  },
  {
    name: "development with no address is not",
    nodeEnv: "development",
    url: undefined,
    secure: false,
  },
  {
    name: "development at an http address is not",
    nodeEnv: "development",
    url: http,
    secure: false,
  },
  {
    name: "development at an https address is",
    nodeEnv: "development",
    url: https,
    secure: true,
  },
];

describe("secureCookies", () => {
  it.each(cells)("$name", ({ nodeEnv, url, secure }) => {
    expect(secureCookies({ nodeEnv, url })).toBe(secure);
  });

  it("test counts as development", () => {
    expect(secureCookies({ nodeEnv: "test", url: undefined })).toBe(false);
    expect(secureCookies({ nodeEnv: "test", url: http })).toBe(false);
    expect(secureCookies({ nodeEnv: "test", url: https })).toBe(true);
    expect(secureCookies({ nodeEnv: undefined, url: undefined })).toBe(false);
  });

  it("an address decides by its exact https:// start, as it always has", () => {
    expect(
      secureCookies({ nodeEnv: "production", url: "HTTPS://x.test" }),
    ).toBe(false);
  });
});

describe("the session cookies Better Auth will set", () => {
  it.each(cells)("$name", async ({ nodeEnv, url, secure }) => {
    const { authCookies } = await buildAuth({ nodeEnv, url }).$context;
    const prefix = secure ? "__Secure-kiln." : "kiln.";

    expect(authCookies.sessionToken.name).toBe(`${prefix}session_token`);
    expect(authCookies.sessionData.name).toBe(`${prefix}session_data`);
    for (const cookie of [authCookies.sessionToken, authCookies.sessionData]) {
      expect(cookie.attributes.secure).toBe(secure);
      expect(cookie.attributes.httpOnly).toBe(true);
      expect(cookie.attributes.sameSite).toBe("lax");
    }
  });

  it("the secure flag is stated in the options, not left to the library", async () => {
    const on = await buildAuth({ nodeEnv: "production", url: undefined })
      .$context;
    const off = await buildAuth({ nodeEnv: "development", url: undefined })
      .$context;

    expect(on.options.advanced?.useSecureCookies).toBe(true);
    expect(off.options.advanced?.useSecureCookies).toBe(false);
  });
});
