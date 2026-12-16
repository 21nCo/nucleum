import type { CaptureResult } from "posthog-js";
import { describe, expect, it } from "vitest";
import {
  createPosthogCaptureFilter,
  resolveRedactedErrorPayload
} from "./posthog-redaction";

const CREDENTIAL = "test-credential-value";

describe("PostHog redaction at the SDK boundary", () => {
  const relative = `/share?id=1#${CREDENTIAL}`;
  const redirect = `https://app.example.test/notes?next=${encodeURIComponent(encodeURIComponent(relative))}`;

  it.each([
    ["relative share URL", relative, "/share?id=1"],
    [
      "encoded redirect",
      redirect,
      encodeURIComponent(encodeURIComponent("/share?id=1"))
    ],
    ["single-quoted token", `token='${CREDENTIAL} with spaces'`, "token"],
    [
      "escaped token",
      JSON.stringify(
        JSON.stringify({ access_token: `"quoted" ${CREDENTIAL}` })
      ),
      "access_token"
    ],
    [
      "camelCase fields in serialized diagnostics",
      JSON.stringify({
        message: `oauthCode='${CREDENTIAL}'`,
        oauthState: CREDENTIAL,
        authToken: CREDENTIAL,
        errorCode: "invalid"
      }),
      "invalid"
    ]
  ])(
    "redacts a %s in captures and exception messages",
    (_label, value, kept) => {
      const { beforeSend } = createPosthogCaptureFilter();
      const result = beforeSend({
        event: "$exception",
        properties: { detail: value },
        $set: { detail: value },
        $set_once: { detail: value }
      } as CaptureResult);
      const error = resolveRedactedErrorPayload({ error: new Error(value) });
      for (const detail of [
        result?.properties.detail,
        result?.$set?.detail,
        result?.$set_once?.detail,
        (error as Error).message,
        (error as Error).stack
      ]) {
        expect(detail).toContain(kept);
        expect(detail).not.toContain(CREDENTIAL);
      }
    }
  );

  it("redacts OAuth fields and preserves unrelated diagnostic codes", () => {
    const diagnostic = {
      statusCode: 401,
      errorCode: "invalid",
      postcode: "1234",
      encode: true
    };
    const payload = resolveRedactedErrorPayload({
      message: {
        ...diagnostic,
        code: CREDENTIAL,
        authorization_code: CREDENTIAL,
        oauthCode: CREDENTIAL,
        oauthState: CREDENTIAL,
        authToken: CREDENTIAL
      }
    });
    expect(payload).not.toContain(CREDENTIAL);
    expect(JSON.parse(payload as string)).toMatchObject(diagnostic);
  });
});
