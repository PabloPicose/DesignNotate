import { build, context } from "esbuild";
import { spawnSync } from "node:child_process";

const watch = process.argv.includes("--watch");
const builder = await context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2022",
  outfile: "main.js",
  sourcemap: watch ? "inline" : false,
  minify: !watch,
  logLevel: "info",
});

if (watch) {
  await builder.watch();
} else {
  await builder.rebuild();
  await builder.dispose();
}
await build({
  entryPoints: ["src/cli.ts"],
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
