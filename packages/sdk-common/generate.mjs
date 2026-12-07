import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const generatorVersion = "0.1.4";
const httpMethods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const packageDir = process.cwd();
const metadata = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
const require = createRequire(path.join(packageDir, "package.json"));
const { buildOperationCatalog } = require("@apifn/contracts");
const { GENERATOR_VERSION, generateSdk, typescriptTarget, writeSdk } = require("@apifn/sdk");
const [, app] = /^@(memotron|pointron|nucleum)\/sdk$/.exec(metadata.name) ?? [];
if (!app || GENERATOR_VERSION !== generatorVersion || metadata.devDependencies["@apifn/sdk"] !== generatorVersion) {
  throw new Error("Expected a per-app SDK package with @apifn/sdk pinned to " + generatorVersion);
}

const source = `services/account/openapi/${app}.json`;
const spec = JSON.parse(readFileSync(new URL(`../../${source}`, import.meta.url), "utf8"));
if (metadata.version !== spec.info.version) {
  throw new Error(`${metadata.name} version must match ${source} info.version (${spec.info.version})`);
}

/** Supplies the catalog's operation IDs and the REST API's keyed write policy. */
function describeOperations(paths) {
  return Object.entries(paths).flatMap(([route, methods]) => {
    if (!route.startsWith(`/v1/${app}/`)) throw new Error(`Unexpected route in ${source}: ${route}`);
    return Object.entries(methods).filter(([method]) => httpMethods.has(method)).map(([method, operation]) => {
      const binding = { id: operation.operationId, operationId: operation.operationId };
      const headers = operation.parameters ?? [];
      if ((method === "post" || method === "patch") &&
          headers.some(({ in: location, name }) => location === "header" && name === "Idempotency-Key")) {
        binding.idempotency = { semantics: "server", key: { in: "header", name: "Idempotency-Key" } };
      }
      return binding;
    });
  });
}

/** The OpenAPI exporter currently describes the required PAT in prose. */
function withBearerSecurity(document) {
  if (document.security !== undefined) return document;
  return {
    ...document,
    security: [{ personalAccessToken: [] }],
    components: {
      ...document.components,
      securitySchemes: {
        ...document.components?.securitySchemes,
        personalAccessToken: { type: "http", scheme: "bearer" }
      }
    }
  };
}

const { catalog, diagnostics } = buildOperationCatalog(withBearerSecurity(spec), {
  manifestVersion: 1,
  api: { id: app, version: spec.info.version },
  provenance: { source, exporter: "nucleum" },
  serialization: { mediaTypes: ["application/json", "application/problem+json"] },
  operations: describeOperations(spec.paths)
});
if (!catalog) throw new Error(diagnostics.map(({ code, message }) => `${code}: ${message}`).join("\n"));

const secureTypescriptTarget = {
  ...typescriptTarget,
  version: `${typescriptTarget.version}+nucleum.1`,
  emit(context) {
    const output = typescriptTarget.emit(context);
    const runtime = output.files.find((file) => file.path === "src/runtime.ts");
    const protocolCheck = '  check(url.protocol === "http:" || url.protocol === "https:", "baseUrl must use http or https.");';
    if (!runtime?.contents.includes(protocolCheck)) throw new Error("Could not locate the generated base URL protocol check");
    runtime.contents = runtime.contents.replace(protocolCheck, protocolCheck + String.raw`
  const loopback = /^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/.test(url.hostname);
  check(url.protocol === "https:" || loopback, "baseUrl must use HTTPS unless the host is loopback.");`);
    return output;
  }
};

const { name, version, description, license } = metadata;
const result = generateSdk({
  catalog,
  config: {
    target: "typescript",
    unsupported: "fail",
    options: {
      package: { name, version, description, license },
      baseUrl: `https://api.${app}.app`
    }
  },
  targets: [secureTypescriptTarget]
});
if (!result.ok) throw new Error(result.diagnostics.map(({ code, message }) => `${code}: ${message}`).join("\n"));
if (!result.manifest.complete) throw new Error(`Generated an incomplete SDK for ${app}`);
const written = await writeSdk(path.join(packageDir, "dist/generated"), result);
if (!written.ok) throw new Error(written.diagnostics.map(({ code, message }) => `${code}: ${message}`).join("\n"));
