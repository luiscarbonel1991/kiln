import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

// Integration test against the throwaway Postgres (see
// project-repository.db.test.ts for the setup). Requests take the route's own
// path, the auth handler. The limiter's counts live in one map per process, so
// every test has addresses of its own (documentation ranges), used nowhere
// else. No account is made: nothing to clean up.
const enabled =
  process.env.KILN_DB_TESTS === "1" &&
  (process.env.DATABASE_URL ?? "").includes("kiln_test");

describe.skipIf(!enabled)("the sign-in rate limit (database)", async () => {
  const { db } = await import("@/lib/db");
  const auth = await import("@/server/auth");

  const stamp = randomUUID().slice(0, 8);
  const ORIGIN = "http://localhost:3000";

  type Built = ReturnType<typeof auth.buildAuth>;
  const built = new Map<string, Built>();
  const instance = (nodeEnv: string): Built => {
    const found = built.get(nodeEnv);
    if (found) return found;
    const made = auth.buildAuth({ nodeEnv, url: undefined });
    built.set(nodeEnv, made);
    return made;
  };

  const post = (
    nodeEnv: string,
    path: string,
    address: string,
    body: Record<string, string>,
  ) =>
    instance(nodeEnv).handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": address,
        },
        body: JSON.stringify(body),
      }),
    );

  const signIn = (nodeEnv: string, address: string) =>
    post(nodeEnv, "/sign-in/email", address, {
      email: `nobody-${stamp}@kiln.test`,
      password: "not-the-password",
    });

  // Shorter than the shortest password allowed: refused before any write.
  const signUpEmail = `limit-${stamp}@kiln.test`;
  const signUp = (nodeEnv: string, address: string) =>
    post(nodeEnv, "/sign-up/email", address, {
      name: "Nobody",
      email: signUpEmail,
      password: "short",
    });

  // What that body is answered with: 400 for the password while the instance
  // has no owner, 403 once it has one (the sign-up hook runs first). Other
  // test files make and remove studios in this database while these run.
  const SIGN_UP_REFUSED = [400, 403];

  it("the fourth sign-in try within ten seconds from one address is refused", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await signIn("production", "203.0.113.11")).status);
    }
    expect(statuses).toEqual([401, 401, 401]);

    const fourth = await signIn("production", "203.0.113.11");
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers.get("X-Retry-After"))).toBeGreaterThan(0);
  });

  it("a sign-in try from another address right after is answered", async () => {
    for (let i = 0; i < 4; i++) await signIn("production", "203.0.113.21");
    expect((await signIn("production", "203.0.113.21")).status).toBe(429);

    expect((await signIn("production", "203.0.113.22")).status).toBe(401);
  });

  it("tries whose header holds two addresses share one limit, whatever the first one is", async () => {
    const statuses: number[] = [];
    for (const first of ["192.0.2.41", "192.0.2.42", "192.0.2.43"]) {
      statuses.push(
        (await signIn("production", `${first}, 192.0.2.99`)).status,
      );
    }
    expect(statuses).toEqual([401, 401, 401]);

    // A first address never seen before: were it trusted, this try would be
    // answered.
    const fourth = await signIn("production", "192.0.2.44, 192.0.2.99");
    expect(fourth.status).toBe(429);

    // Neither end of those headers was counted as the visitor.
    expect((await signIn("production", "192.0.2.41")).status).toBe(401);
    expect((await signIn("production", "192.0.2.99")).status).toBe(401);
  });

  it("the fourth sign-up try from one address is refused, and no account is made", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await signUp("production", "198.51.100.11")).status);
    }
    for (const status of statuses) expect(SIGN_UP_REFUSED).toContain(status);

    const fourth = await signUp("production", "198.51.100.11");
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers.get("X-Retry-After"))).toBeGreaterThan(0);

    expect(await db.user.count({ where: { email: signUpEmail } })).toBe(0);
  });

  it("a sign-up try from another address right after is answered", async () => {
    for (let i = 0; i < 4; i++) await signUp("production", "198.51.100.21");
    expect((await signUp("production", "198.51.100.21")).status).toBe(429);

    const other = await signUp("production", "198.51.100.22");
    expect(SIGN_UP_REFUSED).toContain(other.status);
    expect(await db.user.count({ where: { email: signUpEmail } })).toBe(0);
  });

  it("a development run never refuses for tries", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await signIn("development", "203.0.113.31")).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401]);
  });
});
