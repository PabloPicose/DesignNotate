import { builtinModules } from "node:module";
import tseslint from "typescript-eslint";
import obsidianmd from "eslint-plugin-obsidianmd";

const nodeModules = [...new Set(builtinModules.flatMap(name => {
  const bare = name.replace(/^node:/, "");
  return [bare, `node:${bare}`];
}))];

export default [
  { ignores: ["node_modules/**", "dist/**", "main.js", "Pruebas/**", "coverage/**"] },
  {
    files: ["src/**/*.ts", "cli/**/*.ts", "tests/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin, obsidianmd },
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-this-alias": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "obsidianmd/prefer-create-el": "error",
      "no-restricted-imports": ["error", {
        paths: nodeModules,
        patterns: [{ group: ["node:*"], message: "Keep Node APIs in the standalone cli/ entry point, not the mobile plugin." }],
      }],
    },
  },
];
