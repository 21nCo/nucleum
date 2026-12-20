import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const workflows = [
  "account-service-deploy",
  "frontend-cloudflare-deploy",
  "frontend-cloudflare-routes"
];
const retiredSecrets = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ROUTES_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];

describe.each(workflows)("%s Cloudflare credentials", (name) => {
  const text = readFileSync(join(root, ".github/workflows", `${name}.yml`), "utf8");
  const devOnly = "${{ secrets.CLOUDFLARE_DEV_API_TOKEN }}";
  const expressions = (text.match(/\$\{\{[^}]*secrets\.CLOUDFLARE[^}]*\}\}/g) ?? []).filter(
    (expression) => expression !== devOnly
  );

  it("selects a token for every environment", () => {
    expect(expressions.length).toBeGreaterThan(0);
    for (const expression of expressions) {
      expect(expression).toMatch(/secrets\.CLOUDFLARE_DEV_API_TOKEN/);
      expect(expression).toMatch(/== 'pre' && secrets\.CLOUDFLARE_DEPLOY_TOKEN_PRE/);
      expect(expression).toMatch(/== 'live' && secrets\.CLOUDFLARE_DEPLOY_TOKEN_LIVE/);
    }
  });

  it("does not read repository-wide Cloudflare secrets", () => {
    for (const secret of retiredSecrets) {
      expect(text).not.toContain(`secrets.${secret}`);
    }
  });

  it("reads the account ID for pre and live from an environment variable", () => {
    const accountExpressions = text.match(/\$\{\{[^}]*CLOUDFLARE_ACCOUNT_ID[^}]*\}\}/g) ?? [];
    for (const expression of accountExpressions) {
      expect(expression).toMatch(/vars\.CLOUDFLARE_ACCOUNT_ID/);
      expect(expression).not.toContain("secrets.CLOUDFLARE_ACCOUNT_ID");
    }
  });
});
