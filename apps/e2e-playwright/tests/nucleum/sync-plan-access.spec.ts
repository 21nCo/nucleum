import { test } from "@playwright/test";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { PlanType } from "@nucleum/schema/account/subscription";
import { expectCurrentSurfaceVisible, getE2EAuthMode } from "../utils/helpers";

test.skip(getE2EAuthMode() !== "offline", "Uses an isolated cached cloud session");

test.use({
  storageState: async ({ baseURL }, use) => {
    await use({
      cookies: [],
      origins: [
        {
          origin: new URL(baseURL!).origin,
          localStorage: [
            {
              name: ClientStorageKey.USER_INFO,
              value: JSON.stringify({
                id: "user:test-sync-user",
                email: "sync-customer@example.test",
                nickName: "Test Sync customer",
                isBootstrapped: true
              })
            },
            {
              name: ClientStorageKey.USER_PLAN,
              value: JSON.stringify({ plan: PlanType.CLOUD_SYNC })
            },
            { name: ClientStorageKey.OFFLINE_MODE, value: "true" }
          ]
        }
      ]
    });
  }
});

test("a Sync customer can open the main app and reload it @auth", async ({
  page
}) => {
  await page.goto("/");
  await expectCurrentSurfaceVisible(page, "calendar");

  await page.reload();
  await expectCurrentSurfaceVisible(page, "calendar");
});
