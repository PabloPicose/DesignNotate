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

  it("simula cambios múltiples sin escribir y rechaza revisiones contradictorias", async () => {
    const path = await vault();
    const engine = createDecision("storage.engine", "Storage", "Motor", "select", ["SQLite", "PostgreSQL"], []);
    const client = createDecision("storage.client", "Storage", "Cliente", "select", ["psql", "DB Browser"], [],
      "", [{ when: [{ decision: "storage.engine", equals: "PostgreSQL" }], options: ["psql"] }]);
    await writeFile(join(path, "Decisions/storage.engine.md"), `---\n${stringify({ designnotate: engine })}---\n`);
    await writeFile(join(path, "Decisions/storage.client.md"), `---\n${stringify({ designnotate: client })}---\n`);
    const changesPath = join(path, "changes.json");
    await writeFile(changesPath, JSON.stringify([
      { id: "storage.engine", answer: "PostgreSQL", status: "accepted", revision: 1 },
      { id: "storage.client", answer: "psql", status: "accepted", revision: 1 },
    ]));
    const result = await runCli(["preview", path, "--changes", changesPath]);
    expect(result.exitCode).toBe(0);
    expect(result.output).toMatchObject({
      format: "designnotate-preview-multiple-v1",
      writes: false,
      steps: [
        { id: "storage.engine", revision: 2 },
        { id: "storage.client", revision: 2 },
      ],
    });
    await writeFile(changesPath, JSON.stringify([
      { id: "storage.engine", answer: "PostgreSQL", status: "accepted" },
      { id: "storage.engine", answer: "SQLite", status: "accepted" },
    ]));
    await expect(runCli(["preview", path, "--changes", changesPath])).rejects.toThrow("dos cambios contradictorios");
  });

  it("usa una carpeta configurada y excluye explícitamente un índice", async () => {
    const path = await vault();
    await rm(join(path, "Decisions"), { recursive: true });
    await mkdir(join(path, "Preguntas"));
    await writeFile(join(path, "designnotate.json"), JSON.stringify({
      decisionsFolder: "Preguntas", exclude: ["Preguntas/Índice.md"],
    }));
    const decision = createDecision("pregunta.unica", "Prueba", "¿Funciona?", "boolean", [], []);
    await writeFile(join(path, "Preguntas/pregunta.md"), `---\n${stringify({ designnotate: decision })}---\n`);
    await writeFile(join(path, "Preguntas/Índice.md"), "# Índice\n");
    const result = await runCli(["context", path]);
    expect(result.exitCode).toBe(0);
    expect(result.output).toMatchObject({ total_decisions: 1 });
  });

  it("consulta una decisión por referencia estructurada", async () => {
    const path = await vault();
    const decision = createDecision("ops.backup", "Operaciones", "¿Cómo restaurar?", "text", [], []);
    await writeFile(join(path, "Decisions/ops.backup.md"), `---\n${stringify({
      designnotate: decision,
      designnotate_refs: [{ kind: "requirement", id: "OPS-12" }],
    })}---\n`);
    const result = await runCli(["context", path, "--ref", "OPS-12"]);
    expect(result.exitCode).toBe(0);
    const report = z.object({
      reference_selection: z.object({
        direct_matches: z.array(z.object({ id: z.string(), path: z.string(), topic: z.string() })),
      }),
      decisions: z.array(z.object({
        reference_statuses: z.array(z.object({ kind: z.string(), status: z.string(), message: z.string() })),
      })),
    }).parse(result.output);
    expect(report.reference_selection.direct_matches).toEqual([
      { id: "ops.backup", path: "Decisions/ops.backup.md", topic: "Operaciones" },
    ]);
    expect(report.decisions[0]?.reference_statuses[0]).toMatchObject({
      kind: "requirement",
      status: "requirement-unverified",
    });
  });

  it("rechaza configuración inválida y rutas exteriores sin crear carpetas", async () => {
    const path = await vault();
    await writeFile(join(path, "designnotate.json"), JSON.stringify({ decisionsFolder: "../Preguntas" }));
    await expect(runCli(["context", path])).rejects.toThrow("ruta relativa");

    await writeFile(join(path, "designnotate.json"), JSON.stringify({
      decisionsFolder: "Preguntas", exclude: ["../Indice.md"],
    }));
    await expect(runCli(["validate", path])).rejects.toThrow("exclusiones");

    await writeFile(join(path, "designnotate.json"), JSON.stringify({ decisionsFolder: "Preguntas" }));
    const result = await runCli(["validate", path]);
    expect(result.exitCode).toBe(1);
    const report = z.object({
      errors: z.array(z.object({ path: z.string(), message: z.string() })),
    }).parse(result.output);
    expect(report.errors[0]?.path).toBe("Preguntas");
    expect(report.errors[0]?.message).toContain("no existe");
  });

  it("rechaza una raíz configurada como enlace simbólico", async () => {
    const path = await vault();
    await rm(join(path, "Decisions"), { recursive: true });
    await mkdir(join(path, "Real"));
    await symlink(join(path, "Real"), join(path, "Preguntas"));
    await writeFile(join(path, "designnotate.json"), JSON.stringify({ decisionsFolder: "Preguntas" }));
    const result = await runCli(["validate", path]);
    expect(result.exitCode).toBe(1);
    const report = z.object({
      errors: z.array(z.object({ path: z.string(), message: z.string() })),
    }).parse(result.output);
    expect(report.errors[0]?.path).toBe("Preguntas");
    expect(report.errors[0]?.message).toContain("enlace simbólico");
  });

  it("detecta rutas de referencia ambiguas y fuera del vault", async () => {
    const path = await vault();
    await mkdir(join(path, "Manual"));
    await mkdir(join(path, "Otra"));
    await writeFile(join(path, "Manual/Operaciones.md"), "# Operaciones\n");
    await writeFile(join(path, "Otra/Operaciones.md"), "# Operaciones\n");
    const decision = createDecision("refs.demo", "Refs", "Referencia", "text", [], []);
    await writeFile(join(path, "Decisions/refs.demo.md"), `---\n${stringify({
      designnotate: decision,
      designnotate_refs: [
        { kind: "note", path: "Operaciones.md", heading: "Operaciones" },
        { kind: "note", path: "../../outside.md" },
      ],
    })}---\n`);
    const result = await runCli(["context", path]);
    expect(result.exitCode).toBe(0);
    const report = z.object({
      decisions: z.array(z.object({
        reference_statuses: z.array(z.object({ status: z.string(), message: z.string() })),
      })),
    }).parse(result.output);
    expect(report.decisions[0]?.reference_statuses.map(status => status.status))
      .toEqual(["ambiguous", "missing"]);
  });

  it("declara etiquetas fuera de la colección y las etiquetas solo en cuerpo", async () => {
    const path = await vault();
    await writeFile(join(path, "Notas.md"), `---\ntags: [design/storage/backup]\n---\n\nTexto con #ia/modelos\n`);
    const decision = createDecision("tag.demo", "Etiquetas", "¿Se indexa?", "boolean", [], []);
    await writeFile(join(path, "Decisions/tag.demo.md"), `---\n${stringify({ designnotate: decision, tags: ["decision", "diseno"] })}---\n`);
    const result = await runCli(["context", path]);
    expect(result.exitCode).toBe(0);
    const report = z.object({
      vault_tag_index: z.object({
        coverage: z.array(z.string()),
        tags: z.array(z.string()),
      }),
    }).parse(result.output);
    expect(report.vault_tag_index.coverage.some(value => value.includes("YAML"))).toBe(true);
    for (const tag of ["design/storage/backup", "ia/modelos", "diseno"]) {
      expect(report.vault_tag_index.tags).toContain(tag);
    }
  });
});

it("distingue secciones, archivos, símbolos sin verificar y raíces desconocidas", async () => {
  const path = await vault();
  await mkdir(join(path, "src"));
  await writeFile(join(path, "src/example.gd"), "class_name Example\n");
  await writeFile(join(path, "Doc.md"), "## Diseño (v1)\n");
  await writeFile(join(path, "designnotate.json"), JSON.stringify({ externalRoots: { code: "src" } }));
  await writeFile(join(path, "Decisions/ejemplo.md"), `---\n${stringify({
    designnotate: createDecision("ejemplo", "General", "¿Activar?", "boolean", [], []),
    designnotate_refs: [
      { kind: "note", path: "Doc.md", heading: "Diseño (v1)" },
      { kind: "note", path: "Doc.md", heading: "Diseño v1" },
      { kind: "code", root: "code", path: "example.gd", symbol: "Example" },
      { kind: "code", root: "code", path: "example.gd" },
      { kind: "test", root: "code", path: "missing.gd" },
      { kind: "test", root: "tests", path: "example.gd" },
    ],
  })}---\n`);
  const result = await readVault(path);
  expect(result.notes[0]?.referenceStatuses?.map(item => item.status)).toEqual([
    "found", "missing", "symbol-unverified", "file-only", "missing", "root-unverified",
  ]);
});
