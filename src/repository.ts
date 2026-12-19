import { App, getFrontMatterInfo, parseYaml, stringifyYaml, TFile } from "obsidian";
import { getAPI } from "obsidian-dataview";
import { z } from "zod";
import { analyze, decisionSchema, snapshotOf } from "./domain";
import type { Decision, DecisionNote, ReferenceStatus } from "./domain";
import { errorMessage, parseNoteMetadata, tagsSchema } from "./metadata";
import { decisionsFolderFrom } from "./config";
import type { VaultConfig } from "./config";
export { errorMessage } from "./metadata";

export const DECISIONS_FOLDER = "Decisions";

interface DataviewBridge {
  version: { compare(operator: string, version: string): unknown };
  index: { initialized: boolean };
  pagePaths(query: string): unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

function isDataviewBridge(value: unknown): value is DataviewBridge {
  return isRecord(value) && isRecord(value.version) && isCallable(value.version.compare) &&
    isRecord(value.index) && typeof value.index.initialized === "boolean" && isCallable(value.pagePaths);
}

export interface VaultState {
  notes: DecisionNote[];
  errors: { path: string; message: string }[];
  vaultTags?: string[];
  analysis?: ReturnType<typeof analyze>;
  readDocument?: (file: TFile) => Promise<string>;
}

function includesDecision(config: VaultConfig, path: string): boolean {
  return path.startsWith(`${config.decisionsFolder}/`) &&
    !config.exclude.some(excluded => path === excluded || path.startsWith(`${excluded}/`));
}

function readDecision(path: string, content: string): DecisionNote | undefined {
  const info = getFrontMatterInfo(content);
  if (!info.exists) return undefined;
  return parseNoteMetadata(path, parseYaml(info.frontmatter));
}

export interface DecisionRepository {
  load(mode?: "display"): Promise<VaultState>;
  create(decision: Decision, tags?: readonly string[]): Promise<void>;
  save(note: DecisionNote, decision: Decision): Promise<void>;
}

export class ObsidianDecisionRepository implements DecisionRepository {
  private readonly app: App;
  private display: Promise<VaultState> | undefined;

  constructor(app: App) {
    this.app = app;
  }

  private async config(): Promise<VaultConfig> {
    const file = this.app.vault.getAbstractFileByPath("designnotate.json");
    if (!(file instanceof TFile)) return decisionsFolderFrom({});
    try {
      return decisionsFolderFrom(JSON.parse(await this.app.vault.read(file)));
    } catch (error) {
      throw new Error(`Configuración designnotate.json inválida: ${errorMessage(error)}`);
    }
  }

  private requireDataview(): DataviewBridge {
    // Dataview's published declarations contain unresolved aliases.
    const api: unknown = getAPI(this.app);
    if (api === undefined || api === null) throw new Error("Instala y activa Dataview para utilizar Designnotate.");
    if (!isDataviewBridge(api)) throw new Error("Dataview devolvió una API incompatible.");
    const compatible = api.version.compare(">=", "0.5.68");
    if (typeof compatible !== "boolean") throw new Error("Dataview devolvió una comparación de versión inválida.");
    if (!compatible) {
      throw new Error("Designnotate requiere Dataview 0.5.68 o posterior.");
    }
    if (!api.index.initialized) throw new Error("Dataview está preparando su índice. Actualiza cuando termine.");
    return api;
  }

  invalidate(): void {
    this.display = undefined;
  }

  // Only passive rendering shares a snapshot. Forms, API calls and writes re-read
  // the vault so they can detect edits even before a metadata event arrives.
  load(mode?: "display"): Promise<VaultState> {
    if (!mode) return this.readState();
    if (this.display) return this.display;
    const pending = this.readState().then(state => {
      state.analysis = analyze(state.notes);
      return state;
    });
    this.display = pending;
    const discard = () => { if (this.display === pending) this.invalidate(); };
    void pending.then(state => { if (state.errors.length) discard(); }, discard);
    return pending;
  }

  private async readState(): Promise<VaultState> {
    const api = this.requireDataview();
    const config = await this.config();
    const paths = new Set<string>();
    const collection = api.pagePaths(`"${config.decisionsFolder}"`);
    // Dataview patches Array.isArray to include DataArray, so isRecord rejects valid results.
    if (typeof collection !== "object" || collection === null || !("array" in collection) || !isCallable(collection.array)) {
      throw new Error("Dataview devolvió una colección de rutas inválida.");
    }
    for (const path of z.array(z.unknown()).parse(collection.array())) {
      if (typeof path !== "string") throw new Error("Dataview devolvió una ruta de nota inválida.");
      if (includesDecision(config, path)) paths.add(path);
    }
    // Include not-yet-indexed notes so malformed or externally edited YAML is not hidden.
    const markdownFiles = this.app.vault.getMarkdownFiles();
    for (const file of markdownFiles) {
      if (includesDecision(config, file.path)) paths.add(file.path);
    }
    // A document can contain hundreds of references to the same Markdown file.
    const contents = new Map<string, Promise<string>>();
    const read = (file: TFile) => {
      const existing = contents.get(file.path);
      if (existing) return existing;
      const pending = this.app.vault.read(file);
      contents.set(file.path, pending);
      return pending;
    };
    const state: VaultState = { notes: [], errors: [], vaultTags: [], readDocument: read };
    await Promise.all([...paths].sort().map(async path => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return;
      try {
        const note = readDecision(path, await read(file));
        if (note) state.notes.push(note);
      } catch (error) {
        console.error(`Designnotate: ${path}`, error);
        state.errors.push({ path, message: errorMessage(error) });
      }
    }));
    // Keep references and embedded source documents, not every raw decision.
    contents.clear();
    state.notes.sort((left, right) => left.path.localeCompare(right.path));
    state.errors.sort((left, right) => left.path.localeCompare(right.path));
    const metadataCache = this.app.metadataCache as unknown as { getTags?: () => Record<string, number> };
    const cachedTags = metadataCache?.getTags?.() ?? {};
    state.vaultTags = [...new Set([
      ...Object.keys(cachedTags).map(tag => tag.replace(/^#/, "")),
      ...state.notes.flatMap(note => note.tags ?? []),
    ])].sort();
    for (const note of state.notes) {
      const statuses: ReferenceStatus[] = [];
      for (const reference of note.references ?? []) {
        if (reference.kind === "requirement") {
          statuses.push({ kind: "requirement", reference, status: "requirement-unverified",
            message: "El catálogo de requisitos no está disponible; la id no se verificó." });
        } else if (reference.kind === "note") {
          const file = this.app.vault.getAbstractFileByPath(reference.path);
          if (!(file instanceof TFile)) {
            const matches = markdownFiles.filter(candidate =>
              candidate.path.split("/").at(-1)?.replace(/\.md$/i, "") ===
              reference.path.split("/").at(-1)?.replace(/\.md$/i, ""));
            statuses.push(matches.length > 1
              ? { kind: "note", reference, status: "ambiguous", message: `Varias notas coinciden: ${matches.map(item => item.path).join(", ")}.` }
              : { kind: "note", reference, status: "missing", location: reference.path, message: "Nota ausente." });
          } else {
            let message = "Nota encontrada.";
            if (reference.heading) {
              const content = await read(file);
              const escaped = reference.heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              if (!new RegExp(`^#{1,6}\\s+${escaped}\\s*$`, "m").test(content)) {
                statuses.push({ kind: "note", reference, status: "missing", location: reference.path,
                  message: `Sección ausente: ${reference.heading}.` });
                continue;
              }
              message = `Nota y sección «${reference.heading}» encontradas.`;
            }
            statuses.push({ kind: "note", reference, status: "found", location: reference.path, message });
          }
        } else {
          const alias = config.externalRoots[reference.root];
          statuses.push(alias
            ? { kind: reference.kind, reference, status: "root-unverified",
              message: "La raíz externa está autorizada, pero este adaptador no resuelve símbolos fuera del vault." }
            : { kind: reference.kind, reference, status: "root-unverified",
              message: `La raíz externa ${reference.root} no tiene permiso local.` });
        }
      }
      note.referenceStatuses = statuses;
    }
    return state;
  }

  async create(decision: Decision, tags: readonly string[] = []): Promise<void> {
    const config = await this.config();
    const parsed = decisionSchema.parse(decision);
    const parsedTags = tagsSchema.parse(["decision", ...tags]);
    const state = await this.load();
    const path = `${config.decisionsFolder}/${parsed.id}.md`;
    if (!includesDecision(config, path)) throw new Error(`La ruta ${path} está excluida en designnotate.json.`);
    const notes = [...state.notes, { path, decision: parsed }];
    const result = analyze(notes).evaluations.get(path);
    if (state.errors.length) throw new Error("Corrige las notas inválidas antes de crear decisiones.");
    if (result?.situation === "invalid") throw new Error(result.messages.join("\n"));
    if (!this.app.vault.getAbstractFileByPath(config.decisionsFolder)) {
      if (config.decisionsFolder === DECISIONS_FOLDER) await this.app.vault.createFolder(DECISIONS_FOLDER);
      else throw new Error(`La carpeta configurada ${config.decisionsFolder} no existe.`);
    }
    await this.app.vault.create(path, `---\n${stringifyYaml({
      designnotate: parsed,
      tags: parsedTags,
    })}---\n\n## Diseño\n\n`);
    this.invalidate();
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
    this.invalidate();
  }
}
