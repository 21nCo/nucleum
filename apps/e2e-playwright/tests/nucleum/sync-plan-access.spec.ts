import { expect, test } from "@playwright/test";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { PlanType } from "@nucleum/schema/account/subscription";
import { isStaticE2EBuild } from "../../config/e2e.config";
import { expectCurrentSurfaceVisible, getE2EAuthMode } from "../utils/helpers";

test.skip(getE2EAuthMode() !== "offline", "Uses an isolated cached cloud session");
test.skip(
  isStaticE2EBuild || process.env.VITE_ENV === "dev",
  "Requires the plan gate, which the static dev suite disables"
);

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
  await expect(page.getByTestId("base-page-layer")).toHaveAttribute(
    "data-layout-ready",
    "true",
    { timeout: 30_000 }
  );
  await expectCurrentSurfaceVisible(page, "calendar");

  await page.reload();
  await expectCurrentSurfaceVisible(page, "calendar");
});
