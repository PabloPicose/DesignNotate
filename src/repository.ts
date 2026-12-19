import { App, getFrontMatterInfo, parseYaml, stringifyYaml, TFile } from "obsidian";
import { getAPI } from "obsidian-dataview";
import { analyze, decisionSchema, snapshotOf } from "./domain";
import type { Decision, DecisionNote } from "./domain";
import { errorMessage, parseNoteMetadata, tagsSchema } from "./metadata";
export { errorMessage } from "./metadata";

export const DECISIONS_FOLDER = "Decisions";

export interface VaultState {
  notes: DecisionNote[];
  errors: { path: string; message: string }[];
}

function readDecision(path: string, content: string): DecisionNote | undefined {
  const info = getFrontMatterInfo(content);
  if (!info.exists) return undefined;
  return parseNoteMetadata(path, parseYaml(info.frontmatter));
}

export interface DecisionRepository {
  load(): Promise<VaultState>;
  create(decision: Decision, tags?: readonly string[]): Promise<void>;
  save(note: DecisionNote, decision: Decision): Promise<void>;
}

export class ObsidianDecisionRepository implements DecisionRepository {
  private readonly app: App;

  constructor(app: App) {
    this.app = app;
  }

  private requireDataview() {
    const api = getAPI(this.app);
    if (!api) throw new Error("Instala y activa Dataview para utilizar Designnotate.");
    if (!api.version.compare(">=", "0.5.68")) {
      throw new Error("Designnotate requiere Dataview 0.5.68 o posterior.");
    }
    if (!api.index.initialized) throw new Error("Dataview está preparando su índice. Actualiza cuando termine.");
    return api;
  }

  async load(): Promise<VaultState> {
    const api = this.requireDataview();
    const paths = new Set<string>();
    for (const path of api.pagePaths(`"${DECISIONS_FOLDER}"`).array()) {
      if (typeof path !== "string") throw new Error("Dataview devolvió una ruta de nota inválida.");
      paths.add(path);
    }
    // Include not-yet-indexed notes so malformed or externally edited YAML is not hidden.
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (file.path.startsWith(`${DECISIONS_FOLDER}/`)) paths.add(file.path);
    }
    const state: VaultState = { notes: [], errors: [] };
    await Promise.all([...paths].sort().map(async path => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return;
      try {
        const note = readDecision(path, await this.app.vault.read(file));
        if (note) state.notes.push(note);
      } catch (error) {
        console.error(`Designnotate: ${path}`, error);
        state.errors.push({ path, message: errorMessage(error) });
      }
    }));
    state.notes.sort((left, right) => left.path.localeCompare(right.path));
    state.errors.sort((left, right) => left.path.localeCompare(right.path));
    return state;
  }

  async create(decision: Decision, tags: readonly string[] = []): Promise<void> {
    const parsed = decisionSchema.parse(decision);
    const parsedTags = tagsSchema.parse(["decision", ...tags]);
    const state = await this.load();
    const path = `${DECISIONS_FOLDER}/${parsed.id}.md`;
    const notes = [...state.notes, { path, decision: parsed }];
    const result = analyze(notes).evaluations.get(path);
    if (state.errors.length) throw new Error("Corrige las notas inválidas antes de crear decisiones.");
    if (result?.situation === "invalid") throw new Error(result.messages.join("\n"));
    if (!this.app.vault.getAbstractFileByPath(DECISIONS_FOLDER)) {
      await this.app.vault.createFolder(DECISIONS_FOLDER);
    }
    await this.app.vault.create(path, `---\n${stringifyYaml({
      designnotate: parsed,
      tags: parsedTags,
    })}---\n\n## Diseño\n\n`);
  }

  async save(note: DecisionNote, decision: Decision): Promise<void> {
    const state = await this.load();
    if (state.errors.length) throw new Error("Corrige las notas inválidas antes de guardar decisiones.");
    const parsed = decisionSchema.parse(decision);
    if (parsed.id !== note.decision.id || parsed.topic !== note.decision.topic ||
        parsed.revision !== note.decision.revision + 1 ||
        JSON.stringify(parsed.history) !== JSON.stringify([...note.decision.history, snapshotOf(note.decision)])) {
      throw new Error("La revisión no conserva la identidad y el historial de la decisión.");
    }
    const evaluation = analyze(state.notes.map(current =>
      current.path === note.path ? { path: note.path, decision: parsed } : current)).evaluations.get(note.path);
    if (evaluation?.situation !== "available") {
      throw new Error("Las dependencias cambiaron o la decisión no está disponible. Actualiza el formulario.");
    }
    const file = this.app.vault.getAbstractFileByPath(note.path);
    if (!(file instanceof TFile)) throw new Error("La nota ya no existe. Actualiza el formulario.");
    await this.app.fileManager.processFrontMatter(file, (metadata: Record<string, unknown>) => {
      const current = decisionSchema.parse(metadata.designnotate);
      if (JSON.stringify(current) !== JSON.stringify(note.decision)) {
        throw new Error("La nota cambió desde que abriste el formulario. Actualiza antes de guardar.");
      }
      metadata.designnotate = parsed;
    });
  }
}
