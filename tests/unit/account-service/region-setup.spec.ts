import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createSecrets, listSecrets } from "../../../services/account/scripts/secrets-store-client.mjs";

const account = new URL("../../../services/account/", import.meta.url);
const tokenSetting = "CLOUDFLARE_SECRETS_STORE_TOKEN";
const databaseSetting = "DATAFN_DATABASE_URL";
const cursorName = "NUCLEUS_ACCOUNT_DEV_FILEFN_LIST_CURSOR_KEY";
const testToken = "test-store-write-token";
const testMigrationUrl = databaseUrl("test-migrate-password");
const testProcessingUrl = databaseUrl("test-processing-password");
const fileValues = (environment: string, region: string) => ({
  [`NUCLEUS_ACCOUNT_${environment}_${region}_FILEFN_R2_ACCESS_KEY_ID`]: "test-r2-access-id",
  [`NUCLEUS_ACCOUNT_${environment}_${region}_FILEFN_R2_SECRET_ACCESS_KEY`]: "test-r2-secret",
  [`NUCLEUS_ACCOUNT_${environment}_FILEFN_R2_ACCOUNT_ID`]: "test-r2-account",
  [`NUCLEUS_ACCOUNT_${environment}_${region}_FILEFN_PROCESSING_DATABASE_URL`]: testProcessingUrl
});
const devValues = fileValues("DEV", "INSOUTH");
const answers = { [tokenSetting]: testToken, [databaseSetting]: testMigrationUrl, ...devValues };
const unusedEnvValue = "test-never-load-this-dotenv-value";
const productionTarget = { account: "test-production-account", store: "3bc19f61d4d8498d9fa50d7175085316" };
const writeTargets: Record<string, { account: string; store: string }> = {
  dev: { account: "test-dev-account", store: "test-dev-store" },
  pre: productionTarget,
  live: productionTarget
};

let directory: string;

function databaseUrl(password: string) {
  const url = new URL("postgres://db.test/data");
  url.username = "test-user";
  url.password = password;
  return url.href;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "nucleum-region-setup-"));
  mkdirSync(join(directory, "scripts"));
  mkdirSync(join(directory, "config"));
  for (const name of ["region-setup", "wrangler-config", "secrets-store-client"]) {
    cpSync(new URL(`scripts/${name}.mjs`, account), join(directory, "scripts", `${name}.mjs`));
  }
  cpSync(new URL("config/environments.json", account), join(directory, "config/environments.json"));
  writeFileSync(join(directory, ".env.local"), `${databaseSetting}=${unusedEnvValue}\n${tokenSetting}=${unusedEnvValue}\n`);
  writeFileSync(join(directory, ".env"), `${databaseSetting}=${unusedEnvValue}\n${tokenSetting}=${unusedEnvValue}\n`);
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const fixture = `
import childProcess from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { createMemoryKeyStore } from '@secfn/keychain/testing';
const scenario = JSON.parse(readFileSync(0, 'utf8'));
const rawInput = new PassThrough();
rawInput.isTTY = !scenario.noTerminal;
rawInput.setRawMode = () => rawInput;
Object.defineProperty(process, 'stdin', { value: rawInput });
process.stdout.isTTY = !scenario.noTerminal;
process.argv = [process.execPath, ...scenario.args];
const entries = scenario.entries ?? {};
const cloud = scenario.cloud ?? {};
const operations = { prompts: [], reads: [], writes: [], migrations: [], keyStore: [] };
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...args) => {
  const prompt = String(chunk).match(/^([A-Za-z_][^\\r\\n]*): $/);
  if (prompt) {
    operations.prompts.push(prompt[1]);
    queueMicrotask(() => rawInput.write((scenario.answers[prompt[1]] ?? '') + '\\r'));
  }
  return write(chunk, ...args);
};
const keys = createMemoryKeyStore({ entries, fail: operation => scenario.keyFailure?.[operation] });
globalThis.openTestKeyStore = () => ({
  available: keys.available,
  get: keys.get,
  async set(name, value) {
    await keys.set(name, value);
    operations.keyStore.push(['set', name]);
  },
  async remove(name) {
    await keys.remove(name);
    operations.keyStore.push(['remove', name]);
  }
});
registerHooks({
  resolve(specifier, context, next) {
    return specifier === '@secfn/keychain'
      ? { url: 'data:text/javascript,export const openKeyStore = globalThis.openTestKeyStore', shortCircuit: true }
      : next(specifier, context);
  }
});
globalThis.fetch = async (url, request) => {
  const parsed = new URL(url);
  if (parsed.origin !== 'https://api.cloudflare.com') throw new Error('Unexpected origin');
  if (request.method === 'GET') {
    operations.reads.push({ path: parsed.pathname, token: request.headers.authorization });
    const names = Object.keys(cloud);
    const page = Number(parsed.searchParams.get('page'));
    return Response.json({ success: true, result: names.slice((page - 1) * 2, page * 2).map(name => ({ name })),
      result_info: { total_pages: Math.ceil(names.length / 2) } });
  }
  if (request.method !== 'POST') throw new Error('Unexpected method');
  const { account, store } = scenario.target;
  if (parsed.pathname !== '/client/v4/accounts/' + account + '/secrets_store/stores/' + store + '/secrets') {
    return Response.json({ success: false, errors: [{ message: 'Unexpected write target' }] }, { status: 403 });
  }
  const [secret] = JSON.parse(request.body);
  operations.writes.push(secret);
  if (scenario.refuse === secret.name || Object.hasOwn(cloud, secret.name)) {
    return Response.json({ success: false, errors: [{ message: Object.values(scenario.answers).join(' ') }] });
  }
  cloud[secret.name] = secret.value;
  return Response.json({ success: true, result: [secret] });
};
childProcess.spawnSync = (command, args, options) => {
  operations.migrations.push({ command, args, stdio: options.stdio, database: options.env.DATAFN_DATABASE_URL,
    dotenv: options.env.DOTENV_CONFIG_PATH, environment: options.env.DATAFN_DEPLOY_ENVIRONMENT,
    rootCa: options.env.DATAFN_DEV_ROOT_CA_PEM });
  const diagnostic = Object.values(scenario.answers).join(' ');
  return scenario.migrationFails ? { status: 1, stdout: diagnostic, stderr: diagnostic } : { status: 0 };
};
syncBuiltinESMExports();
await import(scenario.script);
const saved = Object.fromEntries(await Promise.all((await keys.names()).map(async name => [name, await keys.get(name)])));
writeFileSync(3, JSON.stringify({ ...operations, entries: saved, cloud }));
`;

type Scenario = {
  entries?: Record<string, string>;
  cloud?: Record<string, string>;
  answers?: Record<string, string>;
  refuse?: string;
  noTerminal?: boolean;
  migrationFails?: boolean;
  keyFailure?: Record<string, string>;
};

type Observed = {
  prompts: string[];
  reads: { path: string; token: string }[];
  writes: { name: string; value: string; scopes: string[] }[];
  migrations: { command: string; args: string[]; stdio: string; database: string; dotenv: string; environment: string; rootCa: string }[];
  keyStore: [operation: string, name: string][];
  cloud: Record<string, string>;
  entries: Record<string, string>;
};

function run(args: string[] = ["dev", "insouth"], scenario: Scenario = {}) {
  const secretAnswers = { ...answers, ...scenario.answers };
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", fixture], {
    cwd: new URL("../../../", import.meta.url),
    input: JSON.stringify({ script: join(directory, "scripts/region-setup.mjs"), args, ...scenario, answers: secretAnswers, target: writeTargets[args[0]] }),
    encoding: "utf8",
    timeout: 5_000,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
    env: {
      CLOUDFLARE_DEV_ACCOUNT_ID: "test-dev-account",
      ACCOUNT_DEV_SECRETS_STORE_ID: "test-dev-store",
      CLOUDFLARE_ACCOUNT_ID: "test-production-account",
      DATAFN_INSOUTH_ROOT_CA_PEM: "test-dev-root-ca",
      npm_execpath: "test-npm-entrypoint"
    }
  });
  const output = result.stdout + result.stderr;
  expect(result.error).toBeUndefined();
  expect(result.output[3], output).toBeTruthy();
  const observed: Observed = JSON.parse(result.output[3]!);
  const paths = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  const files = paths.map((path) => readFileSync(path, "utf8")).join("\n");
  const secrets = [...Object.values(secretAnswers).filter((value) => value.startsWith("test-") || value.startsWith("postgres:")),
    ...observed.writes.filter(({ name }) => name === cursorName).map(({ value }) => value)];
  for (const value of secrets) {
    expect(output).not.toContain(value);
    expect(files).not.toContain(value);
    expect(JSON.stringify(observed.migrations.map(({ args }) => args))).not.toContain(value);
  }
  expect(output).not.toContain(unusedEnvValue);
  return { status: result.status, output, ...observed };
}

describe("regional FileFn setup", () => {
  it("keeps the visible confirmation prompt on screen until the operator types", () => {
    const confirmation = "Type pre to continue";
    const answer = "wrong-environment";
    const result = run(["pre", "useast"], { answers: { [confirmation]: answer } });
    expect(result.prompts).toContain(confirmation);
    const afterLabel = result.output.split(`${confirmation}: `)[1];
    expect(afterLabel).toContain(answer);
    expect(afterLabel.slice(0, afterLabel.indexOf(answer))).not.toMatch(/\x1b\[[0-?]*[ -/]*[JK]/);
  });

  it("reuses the environment's R2 account ID when provisioning a second region", () => {
    const first = run();
    expect(first.status).toBe(0);
    const regionValues = fileValues("DEV", "USEAST");
    const expectedNames = Object.keys(regionValues).filter((name) => !Object.hasOwn(devValues, name));
    const second = run(["dev", "useast"], { ...first, answers: regionValues });
    expect(second.status).toBe(0);
    expect(second.prompts).toEqual([databaseSetting, ...expectedNames]);
    expect(second.writes.map(({ name }) => name)).toEqual(expectedNames);
    expect(second.cloud).toEqual({ ...devValues, ...regionValues });
  });

  it("keeps echoed values out of setup client errors and preserves the sync message", async () => {
    const errors = [{ code: 1001, message: `Refused ${testToken}` }, { code: testToken }];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ success: false, errors }, { status: 403 })
    );
    try {
      const args = ["test-account", "test-store", testToken] as const;
      const secrets = [{ name: Object.keys(devValues)[0], value: testToken, scopes: ["workers"] }];
      const diagnostic = new Error("Cloudflare API failed (HTTP 403, codes: [1001])");
      await expect.soft(listSecrets(...args, { allPages: true, redactErrors: true })).rejects.toThrow(diagnostic);
      await expect.soft(createSecrets(...args, secrets, { redirect: "error", redactErrors: true })).rejects.toThrow(diagnostic);
      await expect(createSecrets(...args, secrets)).rejects.toThrow(new Error(`Cloudflare API failed: ${JSON.stringify(errors)}`));
      fetch.mockResolvedValueOnce(new Response(`Refused ${testToken}`, { status: 502 }));
      await expect(listSecrets(...args, { redactErrors: true })).rejects.toThrow(new Error("Cloudflare API failed (HTTP 502, codes: [])"));
    } finally {
      fetch.mockRestore();
    }
  });

  it("provisions the selected dev region and reuses saved credentials in a new process", () => {
    const first = run();
    expect(first.status).toBe(0);
    expect(first.prompts).toEqual(Object.keys(answers));
    expect(first.writes).toEqual(Object.entries(devValues).map(([name, value]) => ({ name, value, scopes: ["workers"] })));
    expect(first.output).toContain("Environment dev, region insouth, Secrets Store test-dev-store.");
    expect(first.output).not.toContain("FILEFN_LIST_CURSOR_KEY");
    expect(first.reads).toEqual([{ path: "/client/v4/accounts/test-dev-account/secrets_store/stores/test-dev-store/secrets", token: `Bearer ${testToken}` }]);
    expect(first.entries).toEqual({
      [`dev/test-dev-account/${tokenSetting}`]: testToken,
      [`dev/insouth/${databaseSetting}`]: testMigrationUrl
    });

    const second = run(["dev", "insouth"], first);
    expect(second.status).toBe(0);
    expect(second.prompts).toEqual([]);
    expect(second.writes).toEqual([]);
    expect(second.keyStore).toEqual([]);
    expect(second.output).toContain("Existing Secrets Store values cannot be read back.");

    const migrated = run(["dev", "insouth", "--migrate"], first);
    expect(migrated.status).toBe(0);
    expect(migrated.prompts).toEqual([]);
    expect(migrated.migrations).toEqual([{
      command: process.execPath, args: ["test-npm-entrypoint", "run", "filefn:migrate"],
      stdio: "ignore", database: testMigrationUrl, dotenv: devNull,
      environment: "dev", rootCa: "test-dev-root-ca"
    }]);
  });

  it("resumes after a refused write and reports a failed migration without its diagnostics", () => {
    const refused = run(undefined, { refuse: Object.keys(devValues)[1] });
    expect(refused.status).toBe(1);
    expect(Object.keys(refused.cloud)).toEqual(Object.keys(devValues).slice(0, 1));
    expect(refused.output).toContain(`Could not create ${Object.keys(devValues)[1]}`);
    const resumed = run(["dev", "insouth", "--migrate"], { cloud: refused.cloud, entries: refused.entries, migrationFails: true });
    expect(resumed.status).toBe(1);
    expect(resumed.prompts).toEqual(Object.keys(devValues).slice(1));
    expect(resumed.cloud).toEqual(devValues);
    expect(resumed.output).toContain("filefn:migrate failed. Check DATAFN_DATABASE_URL");
  });

  it("creates only one cursor key when a future configuration names it", () => {
    const configPath = join(directory, "config/environments.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.secretsStore.names.FILEFN_LIST_CURSOR_KEY = "NUCLEUS_ACCOUNT_{ENV}_FILEFN_LIST_CURSOR_KEY";
    config.environments.dev.omitSecretsStoreBindings.push("FILEFN_LIST_CURSOR_KEY");
    writeFileSync(configPath, JSON.stringify(config));
    const first = run();
    expect(first.status).toBe(0);
    expect(first.prompts).toEqual(Object.keys(answers));
    expect(Buffer.from(first.cloud[cursorName], "base64")).toHaveLength(32);
    const second = run(["dev", "insouth"], first);
    expect(second.status).toBe(0);
    expect(second.writes).toEqual([]);
    expect(second.cloud[cursorName]).toBe(first.cloud[cursorName]);
  });

  it.each(["pre", "live"])("requires the typed name before changing or migrating %s", (environment) => {
    const args = [environment, "useast", "--migrate"];
    const regionValues = fileValues(environment.toUpperCase(), "USEAST");
    const confirmation = `Type ${environment} to continue`;
    const refused = run(args, { answers: { [confirmation]: "wrong-environment" } });
    expect(refused.status).toBe(1);
    expect(refused.output).toContain("Environment confirmation did not match");
    expect(refused.keyStore).toEqual([]);
    expect(refused.writes).toEqual([]);
    expect(refused.migrations).toEqual([]);

    const confirmed = run(args, { answers: { [confirmation]: environment, ...regionValues } });
    expect(confirmed.status).toBe(0);
    expect(confirmed.cloud).toEqual(regionValues);
    expect(confirmed.migrations).toEqual([expect.objectContaining({ environment, rootCa: "" })]);
  });

  it.each([
    [{ noTerminal: true }, "Rerun it from a terminal."],
    [{ keyFailure: { available: "unavailable" } }, "Open a desktop session with an OS key store"],
    [{ keyFailure: { get: "locked" } }, "Unlock the OS key store"]
  ] satisfies [Scenario, string][])("stops before writing with %j", (scenario, guidance) => {
    const result = run(undefined, scenario);
    expect(result.status).toBe(1);
    expect(result.output).toContain(guidance);
    expect(result.prompts).toEqual([]);
    expect(result.reads).toEqual([]);
    expect(result.writes).toEqual([]);
    expect(result.keyStore).toEqual([]);
  });

  it("changes only the requested local credential and forgets both without calling Cloudflare", () => {
    const first = run();
    const changed = run(["dev", "insouth", "--change", tokenSetting], {
      entries: first.entries, cloud: first.cloud, answers: { [tokenSetting]: "test-replacement-token" }
    });
    expect(changed.status).toBe(0);
    expect(changed.prompts).toEqual([tokenSetting]);
    expect(changed.entries).toEqual({
      [`dev/test-dev-account/${tokenSetting}`]: "test-replacement-token",
      [`dev/insouth/${databaseSetting}`]: testMigrationUrl
    });
    expect(changed.writes).toEqual([]);
    const forgotten = run(["dev", "insouth", "--forget"], changed);
    expect(forgotten.status).toBe(0);
    expect(forgotten.entries).toEqual({});
    expect(forgotten.reads).toEqual([]);
    expect(forgotten.writes).toEqual([]);
    expect(forgotten.cloud).toEqual(first.cloud);
  });

  it("migrates the database loaded by setup even if another run changes the stored address", () => {
    const databaseEntry = `dev/insouth/${databaseSetting}`;
    const replacementUrl = databaseUrl("test-concurrent-password");
    instrumentSetup(`
      const open = globalThis.openTestKeyStore;
      globalThis.openTestKeyStore = () => {
        const keys = open();
        return {
          ...keys,
          async get(name) {
            const value = await keys.get(name);
            if (name === ${JSON.stringify(databaseEntry)}) {
              await keys.set(name, ${JSON.stringify(replacementUrl)});
            }
            return value;
          }
        };
      };
    `);
    const result = run(["dev", "insouth", "--migrate"], {
      entries: { [`dev/test-dev-account/${tokenSetting}`]: testToken, [databaseEntry]: testMigrationUrl },
      cloud: devValues
    });
    expect(result.status).toBe(0);
    expect(result.entries[databaseEntry]).toBe(replacementUrl);
    expect(result.migrations.map(({ database }) => database)).toEqual([testMigrationUrl]);
  });

  it.each([
    ["account", "test-dev-account", "test-other-account"],
    ["store", "test-dev-store", "test-other-store"]
  ])("refuses a write sent to another %s", (_part, expected, other) => {
    instrumentSetup(`
      const fetch = globalThis.fetch;
      globalThis.fetch = (url, request) => fetch(
        request.method === 'POST' ? url.replace(${JSON.stringify(expected)}, ${JSON.stringify(other)}) : url,
        request
      );
    `);
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain(`Could not create ${Object.keys(devValues)[0]}`);
    expect(result.writes).toEqual([]);
    expect(result.cloud).toEqual({});
  });

  it.each(["GET", "POST"])("times out while reading a stalled Secrets Store %s response", (method) => {
    instrumentSetup(`
      const fetch = globalThis.fetch;
      AbortSignal.timeout = () => {
        const deadline = new AbortController();
        setTimeout(() => deadline.abort(), 20);
        return deadline.signal;
      };
      globalThis.fetch = (url, request) => {
        if (request.method !== ${JSON.stringify(method)}) return fetch(url, request);
        return new Response(new ReadableStream({
          start(body) {
            request.signal?.addEventListener('abort', () => body.error(request.signal.reason), { once: true });
          }
        }));
      };
    `);
    const result = run(["dev", "insouth", "--migrate"]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("Secrets Store request timed out. Run setup again to resume.");
    expect(result.migrations).toEqual([]);
  });

  it.each([
    ["GET", "stalls"],
    ["GET", "trickles"],
    ["POST", "stalls"],
    ["POST", "trickles"]
  ])("ends a real %s request whose response body %s", async (method, body) => {
    const result = await runOverLoopback(method, (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write("{");
      if (body === "trickles") {
        const trickle = setInterval(() => response.write(" "), 20);
        response.once("close", () => clearInterval(trickle));
      }
    });
    expect(result).toMatchObject({ signal: null, status: 1, requests: [method] });
    expect(result.output).toContain("Secrets Store request timed out. Run setup again to resume.");
    expect(result.output).not.toMatch(/^created /m);
  }, 10_000);

  it.each([204, 205, 304])("passes a real HTTP %i response without a body to the client", async (status) => {
    const result = await runOverLoopback("GET", (_request, response) => {
      response.writeHead(status, { "x-test": "kept", connection: "close" }).end();
    });
    expect(result).toMatchObject({ signal: null, status: 1, requests: ["GET"] });
    expect(result.output).toContain(`client read HTTP ${status} kept`);
    expect(result.output).toContain("Could not list the Secrets Store.");
  }, 10_000);
});

/** Runs setup with real fetch, a short real deadline and forced garbage collection against a loopback server. */
async function runOverLoopback(method: string, respond: RequestListener) {
  const requests: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    requests.push(request.method);
    request.resume();
    respond(request, response);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const script = join(directory, "scripts/region-setup.mjs");
  const source = readFileSync(script, "utf8");
  const shortened = source.replace("secretsStoreTimeoutMs = 30_000", "secretsStoreTimeoutMs = 500");
  expect(shortened).not.toBe(source);
  writeFileSync(script, shortened);
  instrumentSetup(`
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, request) => request.method === ${JSON.stringify(method)}
      ? globalThis.networkFetch(url.replace('https://api.cloudflare.com', ${JSON.stringify(origin)}), request)
      : fetch(url, request);
    const json = Response.prototype.json;
    Response.prototype.json = function () {
      console.log('client read HTTP ' + this.status + ' ' + this.headers.get('x-test'));
      return json.call(this);
    };
    setInterval(() => gc(), 25).unref();
  `);
  const child = spawn(process.execPath, [
    "--expose-gc", "--input-type=module", "--eval", `globalThis.networkFetch = globalThis.fetch;\n${fixture}`
  ], {
    cwd: new URL("../../../", import.meta.url),
    timeout: 5_000,
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "pipe", "pipe"],
    env: { CLOUDFLARE_DEV_ACCOUNT_ID: writeTargets.dev.account, ACCOUNT_DEV_SECRETS_STORE_ID: writeTargets.dev.store }
  });
  try {
    let output = "";
    let written = "";
    child.stdout!.on("data", (chunk) => { output += chunk; });
    child.stderr!.on("data", (chunk) => { output += chunk; });
    child.stdio[3]!.on("data", (chunk) => { written += chunk; });
    child.stdin!.end(JSON.stringify({ script, args: ["dev", "insouth"], answers, target: writeTargets.dev }));
    const [status, signal] = await once(child, "close");
    expect(() => JSON.parse(written), output).not.toThrow();
    return { status, signal, output, requests };
  } finally {
    child.kill("SIGKILL");
  }
}

/** Installs a per-case stand-in before loading the real setup command. */
function instrumentSetup(source: string) {
  const entry = join(directory, "scripts/region-setup.mjs");
  cpSync(entry, join(directory, "scripts/region-setup-under-test.mjs"));
  writeFileSync(entry, `${source}\nawait import('./region-setup-under-test.mjs');\n`);
}
