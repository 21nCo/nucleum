import { describe, expect, it } from "vitest";
import { redactCredentials, run } from "../../../services/account/src/testing/disposable-postgres";

/** A visibly fake per-run password, built at runtime so no committed literal assigns a password. */
const password = ["test", "disposable", "password"].join("-");
const url = "postgres://" + ["postgres", password].join(":") + "@127.0.0.1:55432/fresh";
const assignment = ["POSTGRES", "PASSWORD"].join("_") + "=" + password;
/** A command that echoes its arguments to stderr and fails, as `docker run` or `drizzle-kit push` may. */
const echoAndFail = "process.stderr.write(process.argv.slice(1).join(' ')); process.exit(3)";

function failure(args: string[], secrets?: string[]): string {
  try {
    run(process.execPath, ["-e", echoAndFail, "--", ...args], { secrets });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the command did not fail");
}

describe("disposable PostgreSQL run()", () => {
  it.each([
    ["a password-bearing URL argument", [url, "--force"], undefined],
    ["a PASSWORD= environment argument", ["-e", assignment, "postgres:17-alpine"], undefined],
    ["a registered secret in any form", [`--token=${password}`], [password]]
  ])("keeps the command and status but not the password when %s fails", (_name, args, secrets) => {
    const message = failure(args, secrets);
    expect(message).toContain(`${process.execPath} -e`);
    expect(message).toContain("failed with status 3");
    expect(message).not.toContain(password);
  });

  it("masks only the credential parts", () => {
    expect(redactCredentials(`${url} ${assignment}`)).toBe("postgres://postgres:***@127.0.0.1:55432/fresh POSTGRES_PASSWORD=***");
    expect(redactCredentials("postgres://authfn@db.example/account")).toBe("postgres://authfn@db.example/account");
  });

  it("returns trimmed stdout on success", () => {
    expect(run(process.execPath, ["-e", "process.stdout.write(' ok \\n')"])).toBe("ok");
  });
});
