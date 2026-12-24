import { beforeEach, describe, expect, it } from "vitest";
import { captureUrlToken, takeUrlToken } from "./sheet-url-token";

describe("share sheet start-up token", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("can be captured ahead of its reader", () => {
    window.history.replaceState(
      null,
      "",
      "/sheet?token=test-api-token&source=share_extension#base"
    );
    captureUrlToken();

    expect(window.location.search).toBe("?source=share_extension");
    expect(window.location.hash).toBe("#base");
    expect(takeUrlToken()).toBe("test-api-token");
    expect(takeUrlToken()).toBeNull();
  });

  it("leaves other addresses alone", () => {
    window.history.replaceState(null, "", "/sheet?source=share%20extension");

    expect(takeUrlToken()).toBeNull();
    expect(window.location.search).toBe("?source=share%20extension");
  });
});
