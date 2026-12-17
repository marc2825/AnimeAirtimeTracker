import { afterEach, expect, it, vi } from "vitest";

import robots from "../../app/robots";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("temporarily pauses only Applebot and restores the common exclusions on release", () => {
  const common = { userAgent: "*", allow: "/", disallow: ["/*?", "/api/"] };
  vi.stubEnv("ALLOW_APPLEBOT", undefined);
  expect(robots().rules).toEqual([common, { userAgent: "Applebot", disallow: "/" }]);
  vi.stubEnv("ALLOW_APPLEBOT", "true");
  expect(robots().rules).toEqual([common]);
});
