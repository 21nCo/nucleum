import { describe, expect, it } from "vitest";
import {
  createPosthogCaptureFilter,
  redactSensitiveValue,
  resolveRedactedErrorPayload
} from "./posthog-redaction";

const CREDENTIAL = "test-credential-value";
const ORIGIN = "https://app.example.test";
const encodeTimes = (value: string, levels: number) =>
  Array.from({ length: levels }).reduce<string>(
    (encoded) => encodeURIComponent(encoded),
    value
  );

describe("PostHog redaction at the SDK boundary", () => {
  const relative = `/share?id=1#${CREDENTIAL}`;
  const redirect = `https://app.example.test/notes?next=${encodeURIComponent(encodeURIComponent(relative))}`;

  it.each([
    ["relative share URL", relative, "/share"],
    [
      "encoded redirect",
      redirect,
      `next=${encodeURIComponent(encodeURIComponent("/share"))}`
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
      `next=${encodeURIComponent(encodeURIComponent("./share"))}`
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
      const encode = (value: string) => encodeTimes(value, levels);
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

describe("PostHog redaction of URL parameter values", () => {
  const decodeFully = (value: string) => {
    let current = value;
    for (let level = 0; level < 8; level++) {
      try {
        const next = decodeURIComponent(current);
        if (next === current) break;
        current = next;
      } catch {
        break;
      }
    }
    return current;
  };
  const expectStableRedaction = (value: string) => {
    const redacted = redactSensitiveValue(value) as string;
    expect(redactSensitiveValue(redacted)).toBe(redacted);
    return redacted;
  };

  const shapes = {
    absolute: `${ORIGIN}/share`,
    "protocol-relative": "//app.example.test/oauth/google",
    "root-relative": "/share",
    "dot-relative": "./share",
    "parent-relative": "../share",
    "bare share": "share",
    "bare oauth": "oauth/google",
    "path-relative with a query": "notes/view?id=1"
  };
  const payloads = [
    "fragment",
    "token",
    "code",
    "state",
    "access_token",
    "oauthCode",
    "oauthState",
    "authToken"
  ];
  const withPayload = (reference: string, payload: string) => {
    if (payload === "fragment") return `${reference}#${CREDENTIAL}`;
    const separator = reference.includes("?") ? "&" : "?";
    return `${reference}${separator}${payload}=${CREDENTIAL}`;
  };
  const percentEncodeEvery = (value: string) =>
    Array.from(
      value,
      (character) =>
        `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
    ).join("");
  const inNextRedirect = (target: string, reference: string) => ({
    value: `${ORIGIN}/login?next=${target}`,
    kept: `${ORIGIN}/login?next=`,
    decodedRoute: `${ORIGIN}/login?next=${reference}`
  });
  const atTopLevel = (target: string, reference: string) => ({
    value: target,
    kept: reference,
    decodedRoute: reference
  });
  const caseMatrix = (
    form: string,
    payloadList: string[],
    levelList: number[],
    build: (reference: string, payload: string, levels: number) => string,
    place = inNextRedirect,
    shapeNames = Object.keys(shapes)
  ) =>
    shapeNames.flatMap((shape) =>
      payloadList.flatMap((payload) =>
        levelList.map((levels) => ({
          shape,
          payload,
          levels,
          form,
          decodedKept: "",
          ...place(
            build(shapes[shape as keyof typeof shapes], payload, levels),
            shapes[shape as keyof typeof shapes]
          )
        }))
      )
    );
  const encodeDelimiters = (pairs: string, levels: number) =>
    pairs.replace(/[=&#]/g, (delimiter) => encodeTimes(delimiter, levels));
  const withQueryPayload = (reference: string, payload: string) => {
    const [path, query = "id=1"] = reference.split("?");
    return { path, pairs: withPayload(`?${query}`, payload).slice(1) };
  };
  const withEncodedPairs = (
    reference: string,
    payload: string,
    levels: number
  ) => {
    const { path, pairs } = withQueryPayload(reference, payload);
    return `${path}?${encodeDelimiters(pairs, levels)}`;
  };
  const withLiteralCredentialValue = (
    reference: string,
    payload: string,
    levels: number
  ) => {
    const { path, pairs } = withQueryPayload(reference, payload);
    const valueStart = pairs.lastIndexOf("=");
    return `${path}?${encodeDelimiters(pairs.slice(0, valueStart), levels)}${pairs.slice(valueStart)}`;
  };
  const withDeeperFragment =
    (queryLevels: number) =>
    (reference: string, _payload: string, levels: number) => {
      const [path] = reference.split("?");
      const fragment = encodeTimes("#", levels);
      return `${path}${encodeTimes(`?id=1${fragment}${CREDENTIAL}`, queryLevels)}`;
    };
  const topLevelShapes = ["absolute", "root-relative"];
  const credentialRouteShapes = Object.keys(shapes).filter(
    (shape) => shape !== "path-relative with a query"
  );
  const deeperFragmentCases = [0, 1, 2].flatMap((queryLevels) =>
    [
      ...caseMatrix(
        `with a fragment encoded deeper than its query encoded ${queryLevels} times`,
        ["fragment"],
        [1, 2],
        withDeeperFragment(queryLevels),
        inNextRedirect,
        credentialRouteShapes
      ),
      ...caseMatrix(
        `at the top level with a fragment encoded deeper than its query encoded ${queryLevels} times`,
        ["fragment"],
        [1, 2],
        withDeeperFragment(queryLevels),
        atTopLevel,
        topLevelShapes
      )
    ].map((entry) => ({ ...entry, decodedKept: entry.decodedRoute }))
  );
  const credentialPayloads = payloads.filter(
    (payload) => payload !== "fragment"
  );
  const credentialCases = [
    ...caseMatrix(
      "encoded",
      payloads,
      [0, 1, 2],
      (reference, payload, levels) =>
        encodeTimes(withPayload(reference, payload), levels)
    ),
    ...caseMatrix(
      "with a literal path and encoded delimiters",
      payloads,
      [1, 2],
      (reference, payload, levels) => {
        const [path] = reference.split("?");
        const target = withPayload(reference, payload);
        return path + encodeTimes(target.slice(path.length), levels);
      }
    ),
    ...caseMatrix(
      "with an encoded parameter name",
      credentialPayloads,
      [1, 2],
      (reference, payload, levels) =>
        withPayload(
          reference,
          encodeTimes(percentEncodeEvery(payload), levels - 1)
        )
    ),
    ...caseMatrix(
      "with encoded pair delimiters",
      payloads,
      [1, 2],
      withEncodedPairs
    ),
    ...caseMatrix(
      "with encoded pair delimiters at the top level",
      payloads,
      [1, 2],
      withEncodedPairs,
      atTopLevel,
      topLevelShapes
    ),
    ...caseMatrix(
      "with encoded delimiters before a literal value",
      credentialPayloads,
      [1, 2],
      withLiteralCredentialValue
    ),
    ...caseMatrix(
      "with encoded delimiters before a literal value at the top level",
      credentialPayloads,
      [1, 2],
      withLiteralCredentialValue,
      atTopLevel,
      topLevelShapes
    ),
    ...deeperFragmentCases
  ];

  it.each(credentialCases)(
    "removes a $payload carried by a $shape redirect $form $levels times",
    ({ value, kept, decodedKept }) => {
      const redacted = expectStableRedaction(value);
      expect(decodeFully(redacted)).not.toContain(CREDENTIAL);
      expect(decodeFully(redacted)).toContain(decodedKept);
      expect(redacted).toContain(kept);
    }
  );

  const routeQueries: Record<string, string> = {
    ...Object.fromEntries(
      payloads.map((payload) => [payload, withPayload("", payload)])
    ),
    "fragment at two depths": `?id=1%2523${CREDENTIAL}%23s`,
    "fragment at two deeper depths": `?id=1%252523${CREDENTIAL}%2523s%23t`
  };
  const routePlacements: Record<
    string,
    {
      shapeNames: string[];
      place: (target: string, route: string) => Record<string, string>;
    }
  > = {
    "inside next= after an ordinary parameter": {
      shapeNames: credentialRouteShapes,
      place: (target, route) => ({
        value: `${ORIGIN}/login?id=1&next=${target}`,
        expected: `${ORIGIN}/login?id=1&next=${route}`
      })
    },
    "at the top level": {
      shapeNames: topLevelShapes,
      place: (target, route) => ({ value: target, expected: route })
    },
    ...Object.fromEntries(
      [1, 2].map((levels) => [
        `in a parameter name encoded ${levels} times`,
        {
          shapeNames: credentialRouteShapes,
          place: (target: string, route: string) => ({
            value: `${ORIGIN}/notes?${encodeTimes(target, levels)}=1&id=1`,
            expected: `${ORIGIN}/notes?${encodeTimes(route, levels)}=[redacted]&id=1`
          })
        }
      ])
    ),
    "in free text": {
      shapeNames: credentialRouteShapes.filter(
        (shape) => !shape.startsWith("bare")
      ),
      place: (target, route) => ({
        value: `see ${target} now`,
        expected: `see ${route} now`
      })
    }
  };
  const credentialRouteCases = Object.entries(routePlacements).flatMap(
    ([placement, { shapeNames, place }]) =>
      caseMatrix(
        placement,
        Object.keys(routeQueries),
        [0, 1, 2],
        (reference, payload, levels) =>
          reference + encodeTimes(routeQueries[payload], levels),
        place,
        shapeNames
      )
  );

  it.each(credentialRouteCases)(
    "keeps only the route of a $shape URL carrying a $payload $form, its query encoded $levels times",
    ({ value, expected }) => {
      const redacted = expectStableRedaction(value);
      expect(decodeFully(redacted)).not.toContain(CREDENTIAL);
      expect(redacted).toBe(expected);
    }
  );

  const ordinaryQueries = [
    "q=C%23",
    "q=C%2523",
    "color=%23ff0000",
    "tag=a%23b&id=1",
    "q=a%20b",
    "q=a+b",
    "statusCode=401&errorCode=invalid&postcode=1234&encode=true",
    "flag",
    "x=1&flag",
    "a%20b",
    "q=C%23&id=1",
    "q=C%2523x%23y&id=1"
  ];
  const preservationCases = ordinaryQueries.flatMap((query) => {
    const plain = `${ORIGIN}/notes?${query}`;
    return [
      { query, form: "a plain URL", value: plain },
      ...[0, 1, 2].flatMap((levels) => [
        {
          query,
          form: `a redirect encoded ${levels} times`,
          value: `${ORIGIN}/login?redirect=${encodeTimes(plain, levels)}`
        },
        ...["/notes", `${ORIGIN}/notes`].flatMap((path) => [
          {
            query,
            form: `a redirect to ${path} with its query encoded ${levels} times`,
            value: `${ORIGIN}/login?next=${path}?${encodeTimes(query, levels)}`
          },
          ...[
            `${path}${encodeTimes(`?${query}`, levels)}`,
            `${ORIGIN}/login?next=${path}${encodeTimes(`?${query}`, levels)}`
          ].map((value) => ({
            query,
            form: `${value.slice(0, value.indexOf(path) + path.length)} with its ? and query encoded ${levels} times`,
            value
          }))
        ])
      ])
    ];
  });

  it.each(preservationCases)(
    "keeps $query byte for byte inside $form",
    ({ value }) => {
      expect(expectStableRedaction(value)).toBe(value);
    }
  );

  it.each([
    [
      "an encoded # in a value",
      `${ORIGIN}/notes?q=C%23`,
      `${ORIGIN}/notes?q=C%23`
    ],
    [
      "an encoded colour",
      `${ORIGIN}/notes?color=%23ff0000`,
      `${ORIGIN}/notes?color=%23ff0000`
    ],
    [
      "an encoded # before another parameter",
      `${ORIGIN}/notes?tag=a%23b&id=1`,
      `${ORIGIN}/notes?tag=a%23b&id=1`
    ],
    [
      "a redirect whose fragment follows an encoded #",
      `${ORIGIN}/login?next=${encodeURIComponent(`/notes?q=C%23#token=${CREDENTIAL}`)}`,
      `${ORIGIN}/login?next=${encodeURIComponent("/notes?q=C%23")}`
    ],
    [
      "a credential assignment in encoded text",
      `${ORIGIN}/notes?q=${encodeURIComponent(`x access_token=${CREDENTIAL}`)}`,
      `${ORIGIN}/notes?q=${encodeURIComponent("x access_token=[redacted]")}`
    ],
    [
      "a fragment-shaped credential assignment in encoded text",
      `${ORIGIN}/notes?ref=${encodeURIComponent(`#token=${CREDENTIAL}`)}`,
      `${ORIGIN}/notes?ref=${encodeURIComponent("#token=[redacted]")}`
    ],
    [
      "a redirect whose query and fragment are encoded after a literal path",
      `${ORIGIN}/login?next=/share%3Fid%3D1%23token%3D${CREDENTIAL}`,
      `${ORIGIN}/login?next=/share`
    ],
    [
      "a redirect whose fragment is encoded after a literal path",
      `${ORIGIN}/login?next=/share%23token%3D${CREDENTIAL}`,
      `${ORIGIN}/login?next=/share`
    ],
    [
      "an absolute redirect whose query is encoded after a literal path",
      `${ORIGIN}/login?next=${ORIGIN}/oauth/google%3Fcode%3D${CREDENTIAL}`,
      `${ORIGIN}/login?next=${ORIGIN}/oauth/google`
    ],
    [
      "a redirect whose parameter name is encoded twice",
      `${ORIGIN}/login?next=/oauth/google?%2563ode=${CREDENTIAL}`,
      `${ORIGIN}/login?next=/oauth/google`
    ],
    [
      "a redirect whose fragment is encoded twice after a literal path",
      `${ORIGIN}/login?next=/share%2523${CREDENTIAL}`,
      `${ORIGIN}/login?next=/share`
    ],
    [
      "a redirect whose pair delimiters are encoded",
      `${ORIGIN}/login?next=/share?id%3D1%23token%3D${CREDENTIAL}`,
      `${ORIGIN}/login?next=/share`
    ],
    [
      "a redirect whose encoded pair has a twice-encoded name",
      `${ORIGIN}/login?next=/oauth/google?%2563ode%3D${CREDENTIAL}%26id%3D1`,
      `${ORIGIN}/login?next=/oauth/google`
    ],
    [
      "a redirect whose credential pair follows an encoded &",
      `${ORIGIN}/login?next=/x?a%26code%3D${CREDENTIAL}`,
      `${ORIGIN}/login?next=/x?a%26code%3D%5Bredacted%5D`
    ],
    [
      "a URL whose pair delimiters are encoded",
      `${ORIGIN}/share?id%3D1%23token%3D${CREDENTIAL}`,
      `${ORIGIN}/share`
    ],
    [
      "a URL whose credential pair is encoded",
      `${ORIGIN}/oauth/cb?code%3D${CREDENTIAL}`,
      `${ORIGIN}/oauth/cb`
    ],
    [
      "an encoded credential pair after a literal pair",
      `${ORIGIN}/login?next=/x?a=1&b%3D2%26token%3D${CREDENTIAL}`,
      `${ORIGIN}/login?next=/x?a=1&b%3D2%26token%3D%5Bredacted%5D`
    ],
    [
      "a literal value continuing an encoded credential pair",
      `${ORIGIN}/login?next=/x?a%26token%3D${CREDENTIAL}=x`,
      `${ORIGIN}/login?next=/x?a%26token%3D%5Bredacted%5D=[redacted]`
    ],
    [
      "a share redirect whose fragment is encoded below its query",
      `${ORIGIN}/login?next=/share?id=1%23${CREDENTIAL}`,
      `${ORIGIN}/login?next=/share`
    ],
    [
      "a share URL whose fragment is encoded below its query",
      `${ORIGIN}/share?id=1%23${CREDENTIAL}`,
      `${ORIGIN}/share`
    ],
    [
      "an OAuth redirect whose fragment is encoded below its query",
      `${ORIGIN}/login?next=/oauth/cb?x=1%23${CREDENTIAL}`,
      `${ORIGIN}/login?next=/oauth/cb`
    ],
    [
      "an encoded share redirect whose fragment is encoded once more",
      `${ORIGIN}/login?next=%2Fshare%3Fid%3D1%2523${CREDENTIAL}`,
      `${ORIGIN}/login?next=%2Fshare`
    ],
    [
      "an absolute share redirect whose fragment is encoded below its query",
      `${ORIGIN}/login?next=${ORIGIN}/share?id=1%23${CREDENTIAL}`,
      `${ORIGIN}/login?next=${ORIGIN}/share`
    ],
    [
      "a nested share redirect whose fragment is encoded twice below its query",
      `${ORIGIN}/login?next=/share/x?id=1%2523${CREDENTIAL}`,
      `${ORIGIN}/login?next=/share/x`
    ],
    [
      "a share URL with fragments at two depths",
      `/share?id=1%2523${CREDENTIAL}%23section`,
      "/share"
    ],
    [
      "an absolute share URL with fragments at two depths",
      `${ORIGIN}/share?id=1%2523${CREDENTIAL}%23section`,
      `${ORIGIN}/share`
    ],
    [
      "a share redirect with fragments at two depths",
      `/login?next=/share?id=1%2523${CREDENTIAL}%23section`,
      "/login?next=/share"
    ],
    [
      "an OAuth URL with fragments at two depths",
      `/oauth/cb?x=1%2523${CREDENTIAL}%23s`,
      "/oauth/cb"
    ],
    [
      "a share URL with fragments at two depths in text",
      `see /share?id=1%2523${CREDENTIAL}%23s now`,
      "see /share now"
    ],
    [
      "an encoded share redirect with fragments at two depths",
      `${ORIGIN}/notes?next=%2Fshare%3Fid%3D1%252523${CREDENTIAL}%2523s&id=1`,
      `${ORIGIN}/notes?next=%2Fshare&id=1`
    ],
    [
      "an encoded share redirect with fragments at two depths on /login",
      `/login?next=%2Fshare%3Fid%3D1%252523${CREDENTIAL}%2523s`,
      "/login?next=%2Fshare"
    ],
    [
      "a share URL with fragments at two depths in a parameter name",
      `${ORIGIN}/notes?%2Fshare%3Fid%3D1%252523${CREDENTIAL}%2523s=1&id=1`,
      `${ORIGIN}/notes?%2Fshare=[redacted]&id=1`
    ],
    [
      "a share URL with an encoded fragment in a parameter name",
      `${ORIGIN}/notes?%2Fshare%3Fid%3D1%2523${CREDENTIAL}=1&id=1`,
      `${ORIGIN}/notes?%2Fshare=[redacted]&id=1`
    ],
    [
      "a share URL in a literal parameter name",
      `${ORIGIN}/notes?/share?id=1%2523${CREDENTIAL}%23s=1&id=1`,
      `${ORIGIN}/notes?/share=[redacted]&id=1`
    ],
    [
      "a parameter named after a route",
      `${ORIGIN}/notes?share=1&id=1`,
      `${ORIGIN}/notes?share=1&id=1`
    ]
  ])("handles %s", (_label, value, expected) => {
    expect(expectStableRedaction(value)).toBe(expected);
  });
});
