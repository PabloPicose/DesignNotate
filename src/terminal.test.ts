import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { z } from "zod";
import { createDecision } from "./domain";
import { readVault, runCli } from "../cli/terminal";

const directories: string[] = [];
async function vault() {
  const path = await mkdtemp(join(tmpdir(), "designnotate-terminal-"));
  directories.push(path);
  await mkdir(join(path, "Decisions"));
  return path;
}
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true });
});

describe("adaptador de terminal", () => {
  it("lee topic, project antiguo y etiquetas sin necesitar Obsidian", async () => {
    const path = await vault();
    const current = createDecision("red", "Multijugador", "¿Habrá red?", "boolean", [], []);
    const { topic, ...legacy } = current;
    await writeFile(join(path, "Decisions/red.md"), `---\n${stringify({ designnotate: { ...legacy, project: topic }, tags: ["juego/red"] })}---\n`);
    const state = await readVault(path);
    expect(state.notes[0]?.decision.topic).toBe("Multijugador");
    expect(state.notes[0]?.tags).toEqual(["juego/red"]);
    const result = await runCli(["context", path, "--tag", "#juego", "--topic", "Multijugador"]);
    expect(result.exitCode).toBe(0);
    expect(result.output).toMatchObject({ selection: { matched: ["Decisions/red.md"] } });
  });

  it("expone YAML inválido y distingue errores de estructura de preguntas pendientes", async () => {
    const path = await vault();
    const parent = createDecision("red", "Multijugador", "¿Habrá red?", "boolean", [], []);
    const child = createDecision("modelo", "Uso de modelos", "¿Qué modelo?", "text", [], [{ decision: parent.id, equals: true }]);
    await writeFile(join(path, "Decisions/red.md"), `---\n${stringify({ designnotate: parent })}---\n`);
    await writeFile(join(path, "Decisions/modelo.md"), `---\n${stringify({ designnotate: child })}---\n`);
    expect((await runCli(["validate", path])).exitCode).toBe(0);
    await writeFile(join(path, "Decisions/rota.md"), "---\ndesignnotate: [\n---\n");
    const result = await runCli(["validate", path]);
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatchObject({ errors: [expect.objectContaining({ code: "invalid-note", path: "Decisions/rota.md" })] });
  });

  it("previsualiza efectos entre temas sin escribir ninguna decisión", async () => {
    const path = await vault();
    const parent = createDecision("red", "Multijugador", "¿Habrá red?", "boolean", [], []);
    const child = createDecision("modelo", "Uso de modelos", "¿Qué modelo?", "text", [], [{ decision: parent.id, equals: true }]);
    const originalParent = `---\n${stringify({ designnotate: parent, tags: ["juego/red"] })}---\n`;
    const originalChild = `---\n${stringify({ designnotate: child, tags: ["ia/modelos"] })}---\n`;
    await writeFile(join(path, "Decisions/red.md"), originalParent);
    await writeFile(join(path, "Decisions/modelo.md"), originalChild);
    const changePath = join(path, "cambio.json");
    await writeFile(changePath, JSON.stringify({ id: "red", answer: true, status: "accepted" }));
    const result = await runCli(["preview", path, "--change", changePath]);
    expect(result.exitCode).toBe(0);
    expect(result.output).toMatchObject({
      writes: false,
      impacts: [expect.objectContaining({ topic: "Uso de modelos", after: "available", tags: ["ia/modelos"] })],
    });
    expect(await readFile(join(path, "Decisions/red.md"), "utf8")).toBe(originalParent);
    expect(await readFile(join(path, "Decisions/modelo.md"), "utf8")).toBe(originalChild);
    const report = z.object({ context: z.object({ decisions: z.array(z.object({ id: z.string(), usable: z.boolean() })) }) }).parse(result.output);
    expect(report.context.decisions.find(item => item.id === "red")?.usable).toBe(true);
  });

  it("rechaza argumentos ambiguos, cambios sin ID y enlaces fuera del vault", async () => {
    const path = await vault();
    await expect(runCli(["context", path, "--tag"])).rejects.toThrow("Falta el valor");
    await expect(runCli(["context", path, "--topic", "uno", "--topic", "dos"])).rejects.toThrow("repetida");
    await expect(runCli(["preview", path])).rejects.toThrow("--change");
    await symlink("/ruta-inexistente-designnotate", join(path, "Decisions/enlace.md"));
    const result = await runCli(["validate", path]);
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatchObject({ errors: [expect.objectContaining({ path: "Decisions/enlace.md" })] });
  });
});
