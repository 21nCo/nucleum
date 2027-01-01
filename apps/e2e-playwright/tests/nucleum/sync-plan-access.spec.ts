import { expect, test } from "@playwright/test";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { PlanType } from "@nucleum/schema/account/subscription";
import { expectCurrentSurfaceVisible, getE2EAuthMode } from "../utils/helpers";

test.skip(getE2EAuthMode() !== "offline", "Uses an isolated cached cloud session");

function cachedPlanState(baseURL: string, plan: PlanType) {
  return {
    cookies: [],
    origins: [
      {
        origin: new URL(baseURL).origin,
        localStorage: [
          {
            name: ClientStorageKey.USER_INFO,
            value: JSON.stringify({
              id: "user:test-plan-user",
              email: "plan-customer@example.test",
              nickName: "Test plan customer",
              isBootstrapped: true
            })
          },
          {
            name: ClientStorageKey.USER_PLAN,
            value: JSON.stringify({ plan })
          },
          { name: ClientStorageKey.OFFLINE_MODE, value: "true" }
        ]
      }
    ]
  };
}

test.use({
  storageState: async ({ baseURL }, use) => {
    await use(cachedPlanState(baseURL!, PlanType.CLOUD_SYNC));
  }
});

test("a Sync customer can open the main app and reload it @auth", async ({
  baseURL,
  browser,
  ignoreHTTPSErrors,
  page
}) => {
  test.setTimeout(120_000);

  const trialAdmitted = await test.step(
    "Check the target with a cached trial",
    async () => {
      const trial = await browser.newContext({
        baseURL,
        ignoreHTTPSErrors,
        storageState: cachedPlanState(baseURL!, PlanType.TRIAL)
      });
      try {
        const trialPage = await trial.newPage();
        await trialPage.goto("/");
        await trialPage.waitForURL(
          ({ pathname }) => /^\/(calendar|error\/access-denied)\/?$/.test(pathname),
          { timeout: 30_000 }
        );
        if (new URL(trialPage.url()).pathname.startsWith("/calendar")) {
          await expectCurrentSurfaceVisible(trialPage, "calendar");
          return true;
        }
        await expect(
          trialPage.getByText("You don't have access to Nucleum.")
        ).toBeVisible();
        return false;
      } finally {
        await trial.close();
      }
    }
  );
  test.skip(trialAdmitted, "The target admits trial accounts with the plan gate disabled");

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
