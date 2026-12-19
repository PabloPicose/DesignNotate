import { build, context } from "esbuild";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const watch = process.argv.includes("--watch");
// Dataview's prebundled library also includes Luxon, Parsimmon, and emoji-regex.
const notices = await Promise.all([
  ["Designnotate", "LICENSE"],
  ["zod", "node_modules/zod/LICENSE"],
  ["yaml", "node_modules/yaml/LICENSE"],
  ["obsidian-dataview", "node_modules/obsidian-dataview/LICENSE.txt"],
  ["luxon", "node_modules/luxon/LICENSE.md"],
  ["parsimmon", "node_modules/parsimmon/LICENSE"],
  ["emoji-regex", "node_modules/emoji-regex/LICENSE-MIT.txt"],
].map(async ([name, path]) => `${name}\n\n${await readFile(path, "utf8")}`));
const builder = await context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2022",
  outfile: "main.js",
  sourcemap: watch ? "inline" : false,
  minify: !watch,
  banner: { js: `/*! ${notices.join("\n\n").replace(/\*\//g, "* /")} */` },
  logLevel: "info",
});

if (watch) {
  await builder.watch();
} else {
  await builder.rebuild();
  await builder.dispose();
}
await build({
  entryPoints: ["cli/main.ts"],
  bundle: true,
  platform: "node",
  packages: "external",
  format: "esm",
  target: "node22",
  outfile: "dist/cli.mjs",
  logLevel: "info",
});
const smoke = spawnSync(process.execPath, ["dist/cli.mjs", "--help"], { encoding: "utf8" });
if (smoke.status !== 0) throw new Error(smoke.error?.message ?? smoke.stderr);
if (typeof JSON.parse(smoke.stdout).help !== "string") throw new Error("La CLI compilada no devuelve su ayuda en JSON.");
