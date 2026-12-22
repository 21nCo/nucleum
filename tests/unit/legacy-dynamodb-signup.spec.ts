import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleOAuthRedirection } from "../../server/common/oauth/oauth.endpoints";
import { CONTEXT } from "../../server/common/account/account.type";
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
let conflicts: number;

const rowKey = (row: { PK: string; SK: string }) => `${row.PK}|${row.SK}`;
const profiles = () => [...rows.values()].filter((row) => row.SK === "profile");

const failure = (name: string) => Object.assign(new Error(name), { name });

/** Throws unless the put keeps the `attribute_not_exists(PK)` promise it states. */
function assertPutAllowed(put: any, errorName: string) {
  if (put.ConditionExpression === undefined) return;
  expect(put.ConditionExpression).toBe("attribute_not_exists(PK)");
  if (rows.has(rowKey(put.Item))) throw failure(errorName);
}

/** In-memory table that answers the commands used by the sign-in path. */
async function sendToTable(command: any): Promise<any> {
  const { input } = command;
  switch (command.constructor.name) {
    case "GetCommand":
      return input.Key.PK.startsWith("user#") && !input.ConsistentRead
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
    case "PutCommand":
      assertPutAllowed(input, "ConditionalCheckFailedException");
      rows.set(rowKey(input.Item), structuredClone(input.Item));
      return {};
    case "TransactWriteCommand": {
      if (conflicts > 0) {
        conflicts -= 1;
        throw Object.assign(failure("TransactionCanceledException"), {
          CancellationReasons: [{ Code: "TransactionConflict" }, { Code: "None" }]
        });
      }
      const puts = input.TransactItems.flatMap((item: any) => item.Put ?? []);
      for (const put of puts) assertPutAllowed(put, "TransactionCanceledException");
      const deletes = input.TransactItems.flatMap((item: any) => item.Delete ?? []);
      for (const { Key, ConditionExpression, ExpressionAttributeValues } of deletes) {
        if (ConditionExpression === undefined) continue;
        expect(ConditionExpression).toBe("userId = :userId");
        if (rows.get(rowKey(Key))?.userId !== ExpressionAttributeValues[":userId"]) {
          throw Object.assign(failure("TransactionCanceledException"), {
            CancellationReasons: [{ Code: "ConditionalCheckFailed" }, { Code: "None" }]
          });
        }
      }
      for (const put of puts) rows.set(rowKey(put.Item), structuredClone(put.Item));
      for (const { Key } of deletes) rows.delete(rowKey(Key));
      return {};
    }
    case "DeleteCommand":
      rows.delete(rowKey(input.Key));
      return {};
    default:
      throw new Error(`Unexpected command ${command.constructor.name}`);
  }
}

beforeEach(() => {
  generateTokenMock.mockClear();
  emailIndexLags = false;
  conflicts = 0;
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

const createdProfile = () => profiles().filter((row) => row.PK !== EXISTING_PROFILE.PK)[0];
const plainId = (row: Row) => String(row.id).replace("user:", "");
const deleteAccount = (id: string) =>
  DatabaseProviderFactory.getProvider().deleteUser({
    id,
    context: CONTEXT.USER,
    db: id,
    region: "global"
  } as any);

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

  it("retries when another sign-up for the same email is still in flight", async () => {
    conflicts = 2;

    const response = await signIn();

    expect(conflicts).toBe(0);
    expect(createdProfile()).toMatchObject({ nickName: "New Example User" });
    expect(response.headers).toMatchObject({ Location: expect.stringContaining("token=") });
  });

  it("keeps the claim and the profile together when a deletion does not go through", async () => {
    await signIn();
    const created = createdProfile();
    conflicts = Infinity;

    await expect(deleteAccount(plainId(created))).rejects.toMatchObject({
      name: "TransactionCanceledException"
    });

    expect(profiles()).toEqual([EXISTING_PROFILE, created]);
    expect(rows.has(`email#${created.emailhash}|claim`)).toBe(true);
  });

  it("lets overlapping deletions of one account both succeed", async () => {
    await signIn();
    const created = createdProfile();

    await Promise.all([deleteAccount(plainId(created)), deleteAccount(plainId(created))]);

    expect(profiles()).toEqual([EXISTING_PROFILE]);
    expect(rows.has(`email#${created.emailhash}|claim`)).toBe(false);
  });

  it("gives a new id to an account that signs up again after deletion", async () => {
    await signIn();
    const deleted = createdProfile();
    await deleteAccount(plainId(deleted));
    expect(profiles()).toEqual([EXISTING_PROFILE]);
    expect(rows.has(`email#${deleted.emailhash}|claim`)).toBe(false);
    rows.set(rowKey(deleted), { PK: deleted.PK, SK: deleted.SK, region: "global" });

    await signIn();

    const [created] = profiles().filter((row) => row.emailhash === deleted.emailhash);
    expect(created.PK).not.toBe(deleted.PK);
    expect(generateTokenMock.mock.calls[1][0]).toBe(plainId(created));
  });

  it("keeps the email claim of another user when an account is deleted", async () => {
    await signIn();
    const holder = createdProfile();
    const duplicate = { ...holder, PK: "user#duplicate-user-id", id: "user:duplicate-user-id" };
    rows.set(rowKey(duplicate), duplicate);

    await deleteAccount("duplicate-user-id");

    expect(profiles()).toEqual([EXISTING_PROFILE, holder]);
    expect(rows.get(`email#${holder.emailhash}|claim`)).toMatchObject({ userId: plainId(holder) });
  });

  it("refuses the sign-in when the claimed profile belongs to another email", async () => {
    emailIndexLags = true;
    await signIn();
    const other = { ...createdProfile(), emailhash: "other-example-hash" };
    rows.set(rowKey(other), other);
    generateTokenMock.mockClear();

    const response = await signIn();

    expect(profiles()).toEqual([EXISTING_PROFILE, other]);
    expect(generateTokenMock).not.toHaveBeenCalled();
    expect(response.headers).toMatchObject({ Location: expect.stringContaining("/error?") });
  });
});
