import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { App } from "obsidian";
import { createDecision, decisionSchema, revise } from "./domain";
import type { Decision } from "./domain";
import { ObsidianDecisionRepository } from "./repository";

const state = vi.hoisted(() => {
  const apiOverride: unknown = undefined;
  const pathsOverride: unknown = undefined;
  return {
    apiOverride,
    pathsOverride,
    files: new Map<string, string>(),
    indexed: [] as string[],
    enabled: true,
    initialized: true,
    supported: true,
    beforeWrite: () => {},
  };
});

vi.mock("obsidian-dataview", () => ({
  getAPI: () => state.apiOverride !== undefined ? state.apiOverride : state.enabled ? {
    version: { compare: () => state.supported },
    index: { initialized: state.initialized },
    pagePaths: () => state.pathsOverride !== undefined ? state.pathsOverride : ({ array: () => state.indexed }),
  } : undefined,
}));

vi.mock("obsidian", async () => {
  const yaml = await import("yaml");
  const { z: schema } = await import("zod");
  class TFile {
    path: string;
    constructor(path: string) { this.path = path; }
  }
  return {
    TFile,
    getFrontMatterInfo: (content: string) => {
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
      return { exists: !!match, frontmatter: match?.[1] ?? "" };
    },
    parseYaml: yaml.parse,
    stringifyYaml: yaml.stringify,
    App: class {
      vault = {
        getMarkdownFiles: vi.fn(() => [...state.files.keys()].map(path => new TFile(path))),
        getAbstractFileByPath: (path: string) => state.files.has(path) ? new TFile(path) : null,
        read: async (file: TFile) => {
          const content = state.files.get(file.path);
          if (content === undefined) throw new Error("No existe.");
          return content;
        },
        createFolder: async () => {},
        create: async (path: string, content: string) => {
          if (state.files.has(path)) throw new Error("La nota ya existe.");
          state.files.set(path, content);
        },
      };
      fileManager = {
        processFrontMatter: async (file: TFile, callback: (metadata: Record<string, unknown>) => void) => {
          state.beforeWrite();
          const content = state.files.get(file.path);
          if (!content) throw new Error("No existe.");
          const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content);
          if (!match) throw new Error("Frontmatter inválido.");
          const metadata = schema.record(schema.string(), schema.unknown()).parse(yaml.parse(match[1] ?? ""));
          callback(metadata);
          state.files.set(file.path, `---\n${yaml.stringify(metadata)}---\n${match[2]}`);
        },
      };
    },
  };
});

function write(decision: Decision): string {
  const path = `Decisions/${decision.id}.md`;
  state.files.set(path, `---\n${stringify({
    designnotate: decision,
    tags: ["decision", "externa"],
    designnotate_refs: [{ kind: "requirement", id: "REQ-1" }],
    other: "conservar",
  })}---\n\nTexto de diseño.\n`);
  return path;
}

function decision(): Decision {
  return createDecision("trabaja", "ejemplo", "¿Trabajas?", "boolean", [], [], "Pregunta inicial.");
}

beforeEach(() => {
  state.files.clear();
  state.indexed = [];
  state.enabled = true;
  state.initialized = true;
  state.supported = true;
  state.beforeWrite = () => {};
  state.apiOverride = undefined;
  state.pathsOverride = undefined;
});

describe("adaptador de Obsidian", () => {
  it("enumera los archivos una sola vez al comprobar varias referencias", async () => {
    const app = new App();
    const item = decision();
    state.files.set("Decisions/trabaja.md", `---\n${stringify({
      designnotate: item,
      designnotate_refs: [
        { kind: "note", path: "ausente.md" },
        { kind: "note", path: "otra.md" },
      ],
    })}---\n`);
    const result = await new ObsidianDecisionRepository(app).load();
    expect(result.notes[0]?.referenceStatuses?.map(reference => reference.status)).toEqual(["missing", "missing"]);
    expect(app.vault.getMarkdownFiles).toHaveBeenCalledTimes(1);
  });

  it("usa una carpeta compartida y rechaza una configuración insegura", async () => {
    const repository = new ObsidianDecisionRepository(new App());
    state.files.set("designnotate.json", JSON.stringify({
      decisionsFolder: "Preguntas",
      exclude: ["Preguntas/Índice.md"],
    }));
    state.files.set("Preguntas/pregunta.md", `---\n${stringify({
      designnotate: decision(),
      tags: ["decision"],
    })}---\n`);
    const loaded = await repository.load();
    expect(loaded.notes.map(note => note.path)).toEqual(["Preguntas/pregunta.md"]);

    state.files.set("designnotate.json", JSON.stringify({ decisionsFolder: "../Preguntas" }));
    await expect(repository.load()).rejects.toThrow("ruta relativa");
  });

  it("exige Dataview activo, compatible y con el índice listo", async () => {
    const repository = new ObsidianDecisionRepository(new App());
    state.enabled = false;
    await expect(repository.load()).rejects.toThrow("Instala y activa");
    state.enabled = true;
    state.initialized = false;
    await expect(repository.load()).rejects.toThrow("preparando su índice");
    state.initialized = true;
    state.supported = false;
    await expect(repository.load()).rejects.toThrow("0.5.68");
  });

  it("incluye cambios externos todavía no indexados y muestra errores de YAML", async () => {
    const valid = write(decision());
    state.files.set("Decisions/rota.md", "---\ndesignnotate: [\n---\n");
    state.files.set("Decisions/normal.md", "# Una nota sin decisión");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await new ObsidianDecisionRepository(new App()).load();
      expect(result.notes.map(note => note.path)).toEqual([valid]);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.path).toBe("Decisions/rota.md");
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("rechaza una API mal formada y comparaciones de versión no booleanas", async () => {
    const repository = new ObsidianDecisionRepository(new App());
    state.apiOverride = { version: { compare: () => true }, index: { initialized: "yes" }, pagePaths: () => [] };
    await expect(repository.load()).rejects.toThrow("API incompatible");
    state.apiOverride = { version: { compare: () => "yes" }, index: { initialized: true }, pagePaths: () => [] };
    await expect(repository.load()).rejects.toThrow("comparación de versión inválida");
  });

  it.each([{}, { array: () => null }])("rechaza colecciones de rutas inválidas", async collection => {
    state.pathsOverride = collection;
    await expect(new ObsidianDecisionRepository(new App()).load()).rejects.toThrow();
  });

  it("lee DataArray aunque Dataview haga que Array.isArray devuelva true", async () => {
    const path = write(decision());
    const array = vi.fn(() => [path]);
    state.pathsOverride = Object.assign([path], { array });
    const result = await new ObsidianDecisionRepository(new App()).load();
    expect(array).toHaveBeenCalledOnce();
    expect(result.notes.map(note => note.path)).toEqual([path]);
  });

  it("rechaza rutas que no son texto", async () => {
    state.pathsOverride = { array: () => [42] };
    await expect(new ObsidianDecisionRepository(new App()).load()).rejects.toThrow("ruta de nota inválida");
  });

  it("conserva el receptor de los métodos de la API y su colección", async () => {
    const path = write(decision());
    const collection = { values: [path], array(): string[] { return this.values; } };
    const api = {
      version: { supported: true, compare(): boolean { return this.supported; } },
      index: { initialized: true },
      collection,
      pagePaths(): typeof collection { return this.collection; },
    };
    state.apiOverride = api;
    const result = await new ObsidianDecisionRepository(new App()).load();
    expect(result.notes.map(note => note.path)).toEqual([path]);
  });

  it("guarda historial y conserva propiedades ajenas y el cuerpo de la nota", async () => {
    const original = decision();
    const path = write(original);
    const repository = new ObsidianDecisionRepository(new App());
    const loaded = await repository.load();
    const note = loaded.notes[0];
    if (!note) throw new Error("Falta la nota.");
    expect(note.tags).toEqual(["decision", "externa"]);
    const revised = revise(original, { answer: false, status: "accepted", reason: "No trabajo." }, loaded.notes);
    await repository.save(note, revised);
    const content = state.files.get(path) ?? "";
    const match = /^---\n([\s\S]*?)\n---\n/.exec(content);
    const metadata = z.record(z.string(), z.unknown()).parse(parse(match?.[1] ?? ""));
    expect(metadata.tags).toEqual(["decision", "externa"]);
    expect(metadata.other).toBe("conservar");
    expect(metadata.designnotate_refs).toEqual([{ kind: "requirement", id: "REQ-1" }]);
    expect(content.endsWith("\nTexto de diseño.\n")).toBe(true);
    const stored = decisionSchema.parse(metadata.designnotate);
    expect(stored.answer).toBe(false);
    expect(stored.history[0]?.answer).toBeNull();
    expect(stored.revision).toBe(2);
  });

  it("rechaza una edición externa concurrente sin sobrescribirla", async () => {
    const original = decision();
    const path = write(original);
    const repository = new ObsidianDecisionRepository(new App());
    const loaded = await repository.load();
    const note = loaded.notes[0];
    if (!note) throw new Error("Falta la nota.");
    const revised = revise(original, { answer: true, status: "accepted", reason: "Trabajo." }, loaded.notes);
    state.beforeWrite = () => { write({ ...original, reason: "Editado desde terminal." }); };
    await expect(repository.save(note, revised)).rejects.toThrow("La nota cambió");
    expect(state.files.get(path)).toContain("Editado desde terminal.");
    expect(state.files.get(path)).not.toContain("revision: 2");
  });

  it("rechaza aceptar si una dependencia cambió después de abrir el formulario", async () => {
    let parent = decision();
    const child = createDecision("cobro", "ejemplo", "¿Cuándo cobras?", "text", [],
      [{ decision: parent.id, equals: true }], "Solo si trabajo.");
    parent = revise(parent, { answer: true, status: "accepted", reason: "Trabajo." },
      [{ path: "Decisions/trabaja.md", decision: parent }]);
    write(parent);
    write(child);
    const repository = new ObsidianDecisionRepository(new App());
    const loaded = await repository.load();
    const note = loaded.notes.find(item => item.decision.id === child.id);
    if (!note) throw new Error("Falta la nota.");
    const revised = revise(child, { answer: "Día 25", status: "accepted", reason: "Contrato." }, loaded.notes);
    write(revise(parent, { answer: false, status: "accepted", reason: "Ya no trabajo." }, loaded.notes));
    await expect(repository.save(note, revised)).rejects.toThrow("Las dependencias cambiaron");
  });

  it("impide crear un ID duplicado o una dependencia inexistente", async () => {
    const original = decision();
    write(original);
    const repository = new ObsidianDecisionRepository(new App());
    await expect(repository.create(original)).rejects.toThrow("ID duplicado");
    const child = createDecision("cobro", "ejemplo", "¿Cuándo cobras?", "text", [],
      [{ decision: "no-existe", equals: true }], "Motivo.");
    await expect(repository.create(child)).rejects.toThrow("Dependencia inexistente");
  });

  it("crea notas con tema y etiquetas consultables sin duplicar la etiqueta decision", async () => {
    const repository = new ObsidianDecisionRepository(new App());
    await repository.create(decision(), ["#ia/modelos", "decision", "cpp/clases"]);
    const loaded = await repository.load();
    expect(loaded.notes[0]?.tags).toEqual(["decision", "ia/modelos", "cpp/clases"]);
    expect(loaded.notes[0]?.decision.topic).toBe("ejemplo");
    expect(state.files.get("Decisions/trabaja.md")).toContain("topic: ejemplo");
    expect(state.files.get("Decisions/trabaja.md")).not.toContain("project:");
  });
});
