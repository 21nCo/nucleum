import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSignInOrigin } from "@nucleum/extensions/sign-in-origins";
import frontendConfig from "../../services/frontend/config/environments.json";
import { webHost } from "../../services/frontend/scripts/frontend-config.mjs";

describe("isSignInOrigin", () => {
  beforeEach(() => {
    vi.stubEnv("PLASMO_PUBLIC_APP_URL", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(Object.keys(frontendConfig.environments))(
    "accepts the deployed %s Memotron web app",
    (environment) => {
      const host = webHost(frontendConfig, environment, "memotron");
      expect(isSignInOrigin(`https://${host}`)).toBe(true);
    }
  );

  it.each(["https://local.memotron.app", "https://local.memotron.app:8443"])(
    "accepts the local web app at %s",
    (origin) => {
      expect(isSignInOrigin(origin)).toBe(true);
    }
  );

  it.each([
    "https://memotron.io",
    "https://memotron.org",
    "https://x.memotron.com",
    "https://memotron.app",
    "https://x.memotron.app",
    "https://web.memotron.app.example.com",
    "https://web.memotron.app:8443",
    "http://web.memotron.app",
    "https://web.nucleum.app",
    "http://localhost:5002",
    "null",
    ""
  ])("refuses %j", (origin) => {
    expect(isSignInOrigin(origin)).toBe(false);
  });

  it("accepts only the exact origin of the configured app URL", () => {
    vi.stubEnv("PLASMO_PUBLIC_APP_URL", "http://localhost:5002/");

    expect(isSignInOrigin("http://localhost:5002")).toBe(true);
    expect(isSignInOrigin("http://localhost:5003")).toBe(false);
    expect(isSignInOrigin("https://localhost:5002")).toBe(false);
  });

  it.each(["", "not a url", "data:text/html,app", "file:///app/index.html"])(
    "ignores the unusable configured app URL %j",
    (appUrl) => {
      vi.stubEnv("PLASMO_PUBLIC_APP_URL", appUrl);

      expect(isSignInOrigin("null")).toBe(false);
      expect(isSignInOrigin("")).toBe(false);
      expect(isSignInOrigin("https://web.memotron.app")).toBe(true);
    }
  );
});
