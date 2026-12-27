import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderConfig } from "../../../services/account/scripts/wrangler-config.mjs";

const environmentsConfig = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../../services/account/config/environments.json"), "utf8")
);
const ENVIRONMENTS = ["local", "dev", "pre", "live"];
const REGIONS = ["insouth", "useast", "euwest"];

/** The committed configuration with one environment's settings replaced; `undefined` leaves a setting out. */
function configWith(environment: string, settings: Record<string, unknown>) {
  const config = structuredClone(environmentsConfig);
  Object.assign(config.environments[environment], settings);
  return JSON.parse(JSON.stringify(config));
}

function expectEnrollment(config: typeof environmentsConfig, environment: string, open: string, testAccountIds: string) {
  const rendered = renderConfig(config, environment);
  for (const region of REGIONS) {
    const { wranglerEnv } = config.environments[environment].regions[region];
    const vars = rendered.split(`[env.${wranglerEnv}.vars]`)[1]?.split("\n[")[0].split("\n") ?? [];
    expect(vars.filter((line: string) => line.startsWith("AUTHFN_TOTP_ENROLLMENT_")), `${environment}/${region}`).toEqual([
      `AUTHFN_TOTP_ENROLLMENT_OPEN = "${open}"`,
      `AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS = "${testAccountIds}"`
    ]);
  }
}

describe("account Worker authenticator enrollment configuration", () => {
  it("covers every configured environment and region", () => {
    expect(Object.keys(environmentsConfig.environments)).toEqual(ENVIRONMENTS);
    for (const environment of ENVIRONMENTS) {
      expect(Object.keys(environmentsConfig.environments[environment].regions), environment).toEqual(REGIONS);
    }
  });

  it.each(ENVIRONMENTS)("restricts enrollment with no test accounts in every %s region", (environment) => {
    expect(environmentsConfig.environments[environment]).toMatchObject({
      totpEnrollmentOpen: false,
      totpEnrollmentTestAccountIds: []
    });
    expectEnrollment(environmentsConfig, environment, "false", "");
  });

  it.each(ENVIRONMENTS)("renders the restricted values when %s leaves the settings out", (environment) => {
    const config = configWith(environment, {
      totpEnrollmentOpen: undefined,
      totpEnrollmentTestAccountIds: undefined
    });
    expect(config.environments[environment]).not.toHaveProperty("totpEnrollmentOpen");
    expect(config.environments[environment]).not.toHaveProperty("totpEnrollmentTestAccountIds");
    expectEnrollment(config, environment, "false", "");
  });

  it("renders the settings an environment gives", () => {
    expectEnrollment(configWith("dev", { totpEnrollmentOpen: true }), "dev", "true", "");
    expectEnrollment(
      configWith("dev", { totpEnrollmentTestAccountIds: ["user_fake_one", "user_fake_two"] }),
      "dev",
      "false",
      "user_fake_one,user_fake_two"
    );
  });

  it.each(["true", 1, null])("rejects %j as the open setting", (totpEnrollmentOpen) => {
    expect(() => renderConfig(configWith("dev", { totpEnrollmentOpen }), "dev")).toThrow(/totpEnrollmentOpen/);
  });

  it.each([
    { list: ["fake@example.test"] },
    { list: ["user_fake_one,user_fake_two"] },
    { list: [""] },
    { list: [7] },
    { list: "user_fake_one" },
    { list: null }
  ])("rejects $list as the test account list", ({ list }) => {
    expect(() => renderConfig(configWith("dev", { totpEnrollmentTestAccountIds: list }), "dev")).toThrow(
      /totpEnrollmentTestAccountIds/
    );
  });
});
