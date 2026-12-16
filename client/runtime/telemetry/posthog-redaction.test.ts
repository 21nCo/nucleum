import { describe, expect, it } from "vitest";
import {
  createPosthogCaptureFilter,
  redactSensitiveValue,
  resolveRedactedErrorPayload
} from "./posthog-redaction";

const CREDENTIAL = "test-credential-value";
const ORIGIN = "https://app.example.test";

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
    ],
    [
      "path-relative share redirect",
      `${ORIGIN}/notes?next=${encodeURIComponent(`./share#${CREDENTIAL}`)}`,
      "next=.%2Fshare"
    ],
    [
      "bare share redirect",
      `${ORIGIN}/notes?next=${encodeURIComponent(`share#${CREDENTIAL}`)}`,
      "next=share"
    ],
    [
      "double-encoded path-relative redirect",
      `${ORIGIN}/notes?next=${encodeURIComponent(encodeURIComponent(`./share?id=1#${CREDENTIAL}`))}`,
      encodeURIComponent(encodeURIComponent("./share?id=1"))
    ],
    [
      "fragment marker encoded once inside a redirect",
      `${ORIGIN}/notes?next=share${encodeURIComponent(encodeURIComponent("#"))}${CREDENTIAL}`,
      "next=share"
    ]
  ])(
    "redacts a %s in captures and exception messages",
    (_label, value, kept) => {
      const { beforeSend } = createPosthogCaptureFilter();
      const result = beforeSend({
        uuid: "00000000-0000-4000-8000-000000000001",
        event: "$exception",
        properties: { detail: value },
        $set: { detail: value },
        $set_once: { detail: value }
      });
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

  it.each([
    ["an ordinary redirect", `${ORIGIN}/notes?id=1`, `${ORIGIN}/notes?id=1`, 1],
    [
      "a redirect containing a space",
      `${ORIGIN}/notes?q=a b&id=1`,
      `${ORIGIN}/notes?q=a b&id=1`,
      1
    ],
    [
      "a credential-carrying redirect",
      `${ORIGIN}/notes?id=1&code=${CREDENTIAL}`,
      `${ORIGIN}/notes?id=1&code=[redacted]`,
      1
    ],
    [
      "a double-encoded credential-carrying redirect",
      `${ORIGIN}/notes?id=1&code=${CREDENTIAL}&tab=2`,
      `${ORIGIN}/notes?id=1&code=[redacted]&tab=2`,
      2
    ]
  ])(
    "keeps %s at its encoding depth and is stable on a second pass",
    (_label, target, kept, levels) => {
      const encode = (value: string) =>
        Array.from({ length: levels }).reduce<string>(
          (encoded) => encodeURIComponent(encoded),
          value
        );
      const redacted = redactSensitiveValue(
        `${ORIGIN}/login?redirect=${encode(target)}`
      );

      expect(redacted).toBe(`${ORIGIN}/login?redirect=${encode(kept)}`);
      expect(redactSensitiveValue(redacted)).toBe(redacted);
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

  it.each([
    ["$pageview", {}],
    ["$snapshot", { $snapshot_data: [{ type: 4, timestamp: 1, data: {} }] }]
  ])("keeps SDK identifiers and every entry of a large %s", (name, extra) => {
    const flags = Object.fromEntries(
      Array.from({ length: 150 }, (_, index) => [
        `$feature/flag-${index}`,
        true
      ])
    );
    const sdkIdentifiers = {
      $session_id: "test-session-id",
      $window_id: "test-window-id",
      distinct_id: "test-distinct-id",
      $anon_distinct_id: "test-anonymous-id"
    };
    const { beforeSend } = createPosthogCaptureFilter();
    const result = beforeSend({
      uuid: "00000000-0000-4000-8000-000000000001",
      event: name,
      properties: {
        ...sdkIdentifiers,
        ...flags,
        ...extra,
        $device_id: `${ORIGIN}/oauth/google?code=${CREDENTIAL}`,
        $active_feature_flags: Object.keys(flags),
        detail: "x".repeat(3000)
      }
    });

    expect(result?.properties).toMatchObject({ ...sdkIdentifiers, ...flags });
    expect(result?.properties.$active_feature_flags).toEqual(
      Object.keys(flags)
    );
    expect(result?.properties.detail).toHaveLength(3000);
    expect(result?.properties.$device_id).toContain("/oauth/google");
    expect(JSON.stringify(result)).not.toContain(CREDENTIAL);
    expect(JSON.stringify(result)).not.toContain("TRUNCATED");
  });
});
