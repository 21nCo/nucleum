import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleOAuthRedirection } from "../../server/common/oauth/oauth.endpoints";
import { DatabaseProviderFactory } from "../../server/database/providers";
import * as cryptoUtils from "../../shared/utils/crypto.utils";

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
  nickName: "Existing Example User",
  GSI1PK: "email#existing-example-hash",
  GSI1SK: EXISTING_ID
};

type Row = Record<string, unknown> & { PK: string; SK: string };

let rows: Map<string, Row>;

const rowKey = (row: { PK: string; SK: string }) => `${row.PK}|${row.SK}`;
const profiles = () => [...rows.values()].filter((row) => row.SK === "profile");

/** In-memory table that answers the commands used by the sign-in path. */
async function sendToTable(command: any): Promise<any> {
  const { input } = command;
  switch (command.constructor.name) {
    case "GetCommand":
      return { Item: rows.get(rowKey(input.Key)) };
    case "QueryCommand":
      return {
        Items: [...rows.values()].filter(
          (row) => row.GSI1PK === input.ExpressionAttributeValues[":pk"]
        )
      };
    case "PutCommand": {
      const key = rowKey(input.Item);
      if (input.ConditionExpression === "attribute_not_exists(PK)" && rows.has(key)) {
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

describe("legacy sign-in with the DynamoDB provider", () => {
  it("leaves an existing user unchanged when state names their id", async () => {
    const response = await handleOAuthRedirection(
      { state: `${EXISTING_ID}:web.pointron.app`, code: "test-code" },
      "google",
      "api.pointron.app"
    );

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

  it("refuses to write over a profile that already has the generated id", async () => {
    vi.spyOn(cryptoUtils, "generateRandomIdv2").mockReturnValue(EXISTING_ID);

    await expect(
      DatabaseProviderFactory.getProvider().createUserIfNotExists({
        email: "new-user@example.com",
        nickName: "New Example User",
        emailParts: {},
        joinDate: "2026-01-01T00:00:00.000Z",
        context: {},
        isOAuth: true,
        oAuthId: "test-sub"
      })
    ).rejects.toMatchObject({ name: "ConditionalCheckFailedException" });

    expect(profiles()).toEqual([EXISTING_PROFILE]);
  });
});
