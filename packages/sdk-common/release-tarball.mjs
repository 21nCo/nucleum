import { readFileSync } from "node:fs";

const packages = [
  ["sdk-memotron", "sdk-memotron"],
  ["sdk-pointron", "sdk-pointron"],
  ["sdk-nucleum", "sdk-nucleum"],
  ["pointron", "sdk-pointron/pointron"]
];

const tag = process.argv[2];
for (const [slug, directory] of packages) {
  const { name, version } = JSON.parse(
    readFileSync(new URL(`../${directory}/package.json`, import.meta.url), "utf8")
  );
  if (tag === `${slug}-v${version}`) {
    const packageName = name.replace(/^@/, "").replace("/", "-");
    process.stdout.write(`${packageName}-${version}.tgz\n`);
    process.exit(0);
  }
}
throw new Error("Expected a package tag with the exact version from its package.json");
