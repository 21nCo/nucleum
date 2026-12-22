import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleOAuthRedirection } from "../../server/common/oauth/oauth.endpoints";
import { DatabaseProviderFactory } from "../../server/database/providers";

const generateTokenMock = vi.hoisted(() =>
  vi.fn(async (userId: string) => ({ token: `test-token-for-${userId}`, isSignup: false }))
);

vi.mock("$lib/server/common/auth", () => ({
  authorize: vi.fn(async () => null),
  generateToken: generateTokenMock
}));

vi.mock("$lib/server/common/oauth/oauth.utils", () => ({
  fetchOAuthUserData: vi.fn(async () => ({
    email: "new-user@example.com",
    name: "New Example User",
    sub: "test-sub"
  }))
}));

const EXISTING_ID = "existing-user-id";
const EXISTING_PROFILE = {
  PK: `user#${EXISTING_ID}`,
  SK: "profile",
  id: `user:${EXISTING_ID}`,
  emailhash: "existing-example-hash",
  nickName: "Existing Example User",
  GSI1PK: "email#existing-example-hash",
  GSI1SK: EXISTING_ID
};

type Row = Record<string, unknown> & { PK: string; SK: string };

let rows: Map<string, Row>;
let emailIndexLags: boolean;

const rowKey = (row: { PK: string; SK: string }) => `${row.PK}|${row.SK}`;
const profiles = () => [...rows.values()].filter((row) => row.SK === "profile");

/** Evaluates the `attribute_not_exists(a) OR attribute_not_exists(b)` conditions the provider uses. */
const conditionHolds = (condition: string | undefined, row: Row | undefined) =>
  !condition ||
  condition.split(" OR ").some((term) => {
    const match = /^attribute_not_exists\((\w+)\)$/.exec(term);
    if (!match) throw new Error(`Unexpected condition ${term}`);
    return row?.[match[1]] === undefined;
  });

/** In-memory table that answers the commands used by the sign-in path. */
async function sendToTable(command: any): Promise<any> {
  const { input } = command;
  switch (command.constructor.name) {
    case "GetCommand":
      return input.Key.SK === "profile" && !input.ConsistentRead
        ? {}
        : { Item: rows.get(rowKey(input.Key)) };
    case "QueryCommand":
      return {
        Items: emailIndexLags
          ? []
          : [...rows.values()].filter(
              (row) => row.GSI1PK === input.ExpressionAttributeValues[":pk"]
            )
      };
    case "PutCommand": {
      const key = rowKey(input.Item);
      if (!conditionHolds(input.ConditionExpression, rows.get(key))) {
        throw Object.assign(new Error("The conditional request failed"), {
          name: "ConditionalCheckFailedException"
        });
      }
      rows.set(key, structuredClone(input.Item));
      return {};
    }
    default:
      throw new Error(`Unexpected command ${command.constructor.name}`);
  }
}

beforeEach(() => {
  generateTokenMock.mockClear();
  emailIndexLags = false;
  rows = new Map();
  rows.set(rowKey(EXISTING_PROFILE), structuredClone(EXISTING_PROFILE));
  rows.set("product#pointron|config", {
    PK: "product#pointron",
    SK: "config",
    oAuthConfig: [{ oauth_slug: "google" }]
  });
  vi.stubEnv("DB_PROVIDER", "dynamodb");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  DatabaseProviderFactory.resetProvider();
  const client = Reflect.get(DatabaseProviderFactory.getProvider(), "client");
  vi.spyOn(client, "send").mockImplementation(sendToTable);
});

afterEach(() => {
  DatabaseProviderFactory.resetProvider();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const signIn = () =>
  handleOAuthRedirection(
    { state: `${EXISTING_ID}:web.pointron.app`, code: "test-code" },
    "google",
    "api.pointron.app"
  );

describe("legacy sign-in with the DynamoDB provider", () => {
  it("leaves an existing user unchanged when state names their id", async () => {
    const response = await signIn();

    expect(rows.get(rowKey(EXISTING_PROFILE))).toEqual(EXISTING_PROFILE);
    const created = profiles().filter((row) => row.PK !== EXISTING_PROFILE.PK);
    expect(created).toHaveLength(1);
    const createdId = String(created[0].id).replace("user:", "");
    expect(created[0]).toMatchObject({
      PK: `user#${createdId}`,
      GSI1SK: createdId,
      nickName: "New Example User"
    });
    expect(generateTokenMock).toHaveBeenCalledTimes(1);
    expect(generateTokenMock.mock.calls[0][0]).toBe(createdId);
    expect(response.headers).toMatchObject({
      Location: expect.stringContaining(`token=test-token-for-${createdId}&`)
    });
  });

  it("returns the stored profile when a first sign-in repeats before the email index updates", async () => {
    emailIndexLags = true;
    const first = await signIn();
    const [created] = profiles().filter((row) => row.PK !== EXISTING_PROFILE.PK);
    const stored = { ...created, nickName: "Renamed Example User" };
    rows.set(rowKey(stored), stored);

    const second = await signIn();

    expect(profiles()).toEqual([EXISTING_PROFILE, stored]);
    expect(second).toEqual(first);
    expect(generateTokenMock).toHaveBeenLastCalledWith(
      String(created.id).replace("user:", ""),
      stored,
      expect.anything()
    );
  });

  it("replaces a leftover row that bootstrapping a deleted account left behind", async () => {
    await signIn();
    const [created] = profiles().filter((row) => row.PK !== EXISTING_PROFILE.PK);
    rows.set(rowKey(created), { PK: created.PK, SK: created.SK, region: "global" });

    const response = await signIn();

    expect(rows.get(rowKey(created))).toMatchObject({
      id: created.id,
      emailhash: created.emailhash,
      nickName: "New Example User"
    });
    expect(response.headers).toMatchObject({ Location: expect.stringContaining("token=") });
  });

  it("refuses the sign-in when the generated id belongs to another email", async () => {
    emailIndexLags = true;
    await signIn();
    const [created] = profiles().filter((row) => row.PK !== EXISTING_PROFILE.PK);
    const other = { ...created, emailhash: "other-example-hash" };
    rows.set(rowKey(other), other);
    generateTokenMock.mockClear();

    const response = await signIn();

    expect(profiles()).toEqual([EXISTING_PROFILE, other]);
    expect(generateTokenMock).not.toHaveBeenCalled();
    expect(response.headers).toMatchObject({ Location: expect.stringContaining("/error?") });
  });
});
