import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const hook = resolve(".githooks/pre-push");
const repositories: string[] = [];

function repository(manifest: string): { path: string; commit: string } {
  const path = mkdtempSync(join(tmpdir(), "designnotate-hook-"));
  repositories.push(path);
  execFileSync("git", ["init", "-q", path]);
  writeFileSync(join(path, "manifest.json"), manifest);
  execFileSync("git", ["-C", path, "add", "manifest.json"]);
  execFileSync("git", [
    "-C", path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit", "-qm", "Fixture",
  ]);
  const commit = execFileSync("git", ["-C", path, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return { path, commit };
}

function runHook(path: string, input: string) {
  return spawnSync(process.execPath, [hook, "origin", "example"], {
    cwd: path, input, encoding: "utf8",
  });
}

afterEach(() => {
  for (const path of repositories.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("hook de publicación", () => {
  it("acepta la versión exacta del commit, incluso con una etiqueta anotada", () => {
    const { path, commit } = repository('{"version":"0.5.0"}');
    execFileSync("git", [
      "-C", path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "tag", "-a", "0.5.0", "-m", "Release", commit,
    ]);
    const tag = execFileSync("git", ["-C", path, "rev-parse", "0.5.0"], { encoding: "utf8" }).trim();
    writeFileSync(join(path, "manifest.json"), '{"version":"9.9.9"}');
    const result = runHook(path, `refs/tags/0.5.0 ${tag} refs/tags/0.5.0 0000000000000000000000000000000000000000\n`);
    expect(result.status).toBe(0);
  });

  it("rechaza el prefijo v y las versiones distintas, también al renombrar la referencia remota", () => {
    const { path, commit } = repository('{"version":"0.5.0"}');
    for (const remote of ["v0.5.0", "0.5.1"]) {
      const result = runHook(path, `refs/heads/main ${commit} refs/tags/${remote} 0000000000000000000000000000000000000000\n`);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("0.5.0");
      expect(result.stderr).toContain(remote);
    }
  });

  it("permite ramas y eliminación de etiquetas", () => {
    const { path, commit } = repository('{"version":"0.5.0"}');
    const result = runHook(path, [
      `refs/heads/main ${commit} refs/heads/main 0000000000000000000000000000000000000000`,
      `(delete) 0000000000000000000000000000000000000000 refs/tags/old ${commit}`,
      "",
    ].join("\n"));
    expect(result.status).toBe(0);
  });

  it("rechaza manifiestos inválidos y cualquier etiqueta incorrecta en un push múltiple", () => {
    const { path, commit } = repository("not json");
    const result = runHook(path, `refs/tags/0.5.0 ${commit} refs/tags/0.5.0 0000000000000000000000000000000000000000\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("manifest.json");

    const valid = repository('{"version":"0.5.0"}');
    const multiple = runHook(valid.path, [
      `refs/tags/0.5.0 ${valid.commit} refs/tags/0.5.0 0000000000000000000000000000000000000000`,
      `refs/tags/v0.5.0 ${valid.commit} refs/tags/v0.5.0 0000000000000000000000000000000000000000`,
      "",
    ].join("\n"));
    expect(multiple.status).not.toBe(0);
  });

  it("se ejecuta en un push real y bloquea solo la etiqueta incorrecta", () => {
    const { path } = repository('{"version":"0.5.0"}');
    const remote = join(path, "remote.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    execFileSync("git", ["-C", path, "config", "core.hooksPath", resolve(".githooks")]);
    const wrong = spawnSync("git", ["-C", path, "push", remote, "HEAD:refs/tags/v0.5.0"], { encoding: "utf8" });
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain("debe coincidir exactamente");
    const correct = spawnSync("git", ["-C", path, "push", remote, "HEAD:refs/tags/0.5.0"], { encoding: "utf8" });
    expect(correct.status).toBe(0);
    expect(execFileSync("git", ["--git-dir", remote, "rev-parse", "refs/tags/0.5.0"], { encoding: "utf8" }).trim())
      .toBe(execFileSync("git", ["-C", path, "rev-parse", "HEAD"], { encoding: "utf8" }).trim());
  });
});
