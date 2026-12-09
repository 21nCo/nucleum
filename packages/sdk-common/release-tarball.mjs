import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

const packages = [
  ["sdk-memotron", "sdk-memotron"],
  ["sdk-pointron", "sdk-pointron"],
  ["sdk-nucleum", "sdk-nucleum"],
  ["pointron", "sdk-pointron/pointron"]
];

const tag = process.argv[2];
for (const [slug, directory] of packages) {
  const { name, version, dependencies } = JSON.parse(
    readFileSync(new URL(`../${directory}/package.json`, import.meta.url), "utf8")
  );
  if (tag === `${slug}-v${version}`) {
    if (slug === "pointron") {
      if (dependencies?.["@pointron/sdk"] !== version) {
        throw new Error(`pointron@${version} must pin @pointron/sdk to the same version`);
      }
      const sdk = `@pointron/sdk@${version}`;
      const npmCli = resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js");
      if (!statSync(npmCli, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`The Node installation must include its npm CLI at ${npmCli}`);
      }
      const lookup = spawnSync(
        process.execPath,
        [npmCli, "view", sdk, "version", "--json", "--prefer-online"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
      );
      if (lookup.error) {
        throw new Error(`Could not start the npm CLI at ${npmCli}`, { cause: lookup.error });
      }
      if (lookup.status !== 0 || lookup.stdout.trim() !== JSON.stringify(version)) {
        throw new Error(`Publish ${sdk} before releasing ${tag}; the registry did not confirm that exact version`);
      }
    }
    const packageName = name.replace(/^@/, "").replace("/", "-");
    process.stdout.write(`${packageName}-${version}.tgz\n`);
    process.exit(0);
  }
}
throw new Error("Expected a package tag with the exact version from its package.json");
