import { describe, it, expect, beforeAll, vi } from "vitest";
import { handleOAuthRedirection } from "./oauth.endpoints";

describe("oauthRedirect", () => {
  it("returns Gone before reading the retired Apple callback body", async () => {
    const response = await handleOAuthRedirection(
      {
        get state() {
          throw new Error("Apple callback body should be ignored");
        }
      },
      "apple",
      "api.memotron.app"
    );
    expect(response).toStrictEqual({
      statusCode: 410,
      headers: { "Content-Type": "text/plain" },
      body: "Apple OAuth callback has been retired"
    });
  });

  it("should handle Google OAuth redirect", async () => {
    const response = await handleOAuthRedirection(
      {
        state: "lypm9lzwmd53tbycw7f7xuow:dev.pointron.app",
        code: "4/0AcvDMrC2Lw0J8c6OSne_SgnbVCi8Xx8MjeVBmN3KGert5S5Q5YxZrYCwT87Gj8sN7VXfRw"
      },
      "google",
      "api.memotron.app"
    );
    expect(response).toEqual({
      statusCode: 302,
      headers: {
        Location: expect.stringMatching(
          /^https:\/\/dev\.pointron\.app\/oauth(\?token=.*|\/error\?error=.*)$/
        )
      },
      body: ""
    });
  }, 10000);
});
