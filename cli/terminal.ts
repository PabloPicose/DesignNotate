import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { contextReport } from "../src/context";
import type { ContextQuery, SourceError } from "../src/context";
import { changeImpact, revise } from "../src/domain";
import type { DecisionNote } from "../src/domain";
import type { ReferenceStatus } from "../src/domain";
import { errorMessage, parseNoteMetadata, tagsSchema } from "../src/metadata";
import { decisionsFolderFrom } from "../src/config";

const changeSchema = z.strictObject({
  id: z.string().min(1),
  answer: z.union([z.boolean(), z.string(), z.null()]),
  status: z.enum(["proposed", "accepted"]).default("proposed"),
  reason: z.string().default(""),
  revision: z.number().int().positive().optional(),
});

export async function readVault(vaultPath: string) {
  const vault = resolve(vaultPath);
  if (!(await stat(vault)).isDirectory()) throw new Error("El vault debe ser un directorio existente.");
  const vaultTags = new Set<string>();
  const markdownPaths = new Set<string>();
  let configValue: unknown = {};
  try {
    const configText = await readFile(join(vault, "designnotate.json"), "utf8");
    configValue = JSON.parse(configText);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  const config = decisionsFolderFrom(configValue);
  const root = join(vault, ...config.decisionsFolder.split("/"));
  const excluded = new Set(config.exclude.map(path => path.replace(/\//g, sep)));
  const notes: DecisionNote[] = [];
  const errors: SourceError[] = [];
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const absolute = join(directory, entry.name);
      const path = relative(vault, absolute).split("\\").join("/");
      if (excluded.has(path) || [...excluded].some(exclusion => path.startsWith(`${exclusion}/`))) continue;
      if (entry.isSymbolicLink()) {
        errors.push({ path, message: `No se siguen enlaces simbólicos dentro de ${config.decisionsFolder}.` });
      } else if (entry.isDirectory()) {
        await visit(absolute);
      } else if (entry.isFile() && entry.name.toLocaleLowerCase().endsWith(".md")) {
        try {
          const content = await readFile(absolute, "utf8");
          const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
          if (!match) {
            if (/^(?:\uFEFF)?---(?:\r?\n|$)/.test(content)) throw new Error("El bloque YAML no tiene cierre.");
            continue;
          }
          const note = parseNoteMetadata(path, parse(match[1] ?? ""));
          if (note) notes.push(note);
        } catch (error) {
          errors.push({ path, message: errorMessage(error) });
        }
      }
    }
  };
  try {
    const rootEntry = await lstat(root);
    if (rootEntry.isSymbolicLink()) {
      errors.push({ path: config.decisionsFolder, message: `${config.decisionsFolder} no puede ser un enlace simbólico.` });
    } else if (!rootEntry.isDirectory()) {
      errors.push({ path: config.decisionsFolder, message: `${config.decisionsFolder} debe ser un directorio.` });
    } else await visit(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      errors.push({ path: config.decisionsFolder, message: `La carpeta configurada ${config.decisionsFolder} no existe.` });
    } else throw error;
  }
  const scanTags = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.name === ".obsidian" || entry.name === "node_modules") continue;
      const absolute = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await scanTags(absolute);
      else if (entry.isFile() && entry.name.toLocaleLowerCase().endsWith(".md")) {
        const content = await readFile(absolute, "utf8");
        markdownPaths.add(relative(vault, absolute).split("\\").join("/"));
        const frontmatter = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
        if (frontmatter) {
          try {
            const metadata = z.record(z.string(), z.unknown()).parse(parse(frontmatter[1] ?? ""));
            for (const tag of tagsSchema.parse(metadata.tags)) vaultTags.add(tag);
          } catch {
            // An unrelated malformed note is reported only in the explicit decision scan.
          }
        }
        for (const match of content.matchAll(/(^|[\s([{"'])#([\p{L}\p{N}_/-]+)/gu)) {
          const tag = match[2]?.replace(/^#/, "");
          if (tag) vaultTags.add(tag);
        }
      }
    }
  };
  await scanTags(vault);
  for (const note of notes) {
    const statuses: ReferenceStatus[] = [];
    for (const reference of note.references ?? []) {
      if (reference.kind === "requirement") {
        statuses.push({
          kind: "requirement", reference,
          status: "requirement-unverified", message: "El catálogo de requisitos no está disponible; la id no se verificó.",
        });
      } else if (reference.kind === "note") {
        const target = resolve(vault, reference.path);
        if (target !== vault && !target.startsWith(`${vault}${sep}`)) {
          statuses.push({ kind: "note", reference, status: "missing", message: "La ruta de nota sale del vault." });
        } else {
          try {
            const targetStat = await lstat(target);
            if (targetStat.isSymbolicLink()) throw new Error("Enlace simbólico.");
            if (!targetStat.isFile()) throw new Error("No es un archivo.");
            let message = "Nota encontrada.";
            if (reference.heading) {
              const content = await readFile(target, "utf8");
              const escaped = reference.heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              if (!new RegExp(`^#{1,6}\\s+${escaped}\\s*$`, "m").test(content)) {
                statuses.push({ kind: "note", reference, status: "missing", location: reference.path,
                  message: `Sección ausente: ${reference.heading}.` });
                continue;
              }
              message = `Nota y sección «${reference.heading}» encontradas.`;
            }
            statuses.push({ kind: "note", reference, status: "found", location: reference.path, message });
          } catch {
            const matches = [...markdownPaths].filter(path =>
              basename(path).replace(/\.md$/i, "") === basename(reference.path).replace(/\.md$/i, ""));
            if (matches.length > 1) {
              statuses.push({ kind: "note", reference, status: "ambiguous", location: reference.path,
                message: `Varias notas coinciden: ${matches.join(", ")}.` });
            } else {
              statuses.push({ kind: "note", reference, status: "missing", location: reference.path,
                message: "Nota ausente." });
            }
          }
        }
      } else {
        const alias = config.externalRoots[reference.root];
        if (!alias) {
          statuses.push({ kind: reference.kind, reference, status: "root-unverified",
            message: `La raíz externa ${reference.root} no tiene permiso local.` });
        } else {
          const root = resolve(vault, alias);
          const target = resolve(root, reference.path);
          if (!target.startsWith(`${root}${sep}`)) {
            statuses.push({ kind: reference.kind, reference, status: "missing", message: "La ruta sale de la raíz autorizada." });
          } else {
            try {
              const targetStat = await lstat(target);
              if (targetStat.isSymbolicLink()) throw new Error("Enlace simbólico.");
              if (!targetStat.isFile()) throw new Error("No es un archivo.");
              statuses.push({
                kind: reference.kind, reference, status: reference.symbol ? "symbol-unverified" : "file-only",
                location: `${reference.root}/${reference.path}`,
                message: reference.symbol
                  ? "Archivo encontrado; no hay analizador de símbolos, el símbolo no se verificó."
                  : "Archivo encontrado; solo se comprobó el archivo.",
              });
            } catch {
              statuses.push({ kind: reference.kind, reference, status: "missing", location: `${reference.root}/${reference.path}`,
                message: "Archivo ausente." });
            }
          }
        }
      }
    }
    note.referenceStatuses = statuses;
  }
  return { notes, errors, vaultTags: [...vaultTags].sort() };
}

export const CLI_HELP = `Designnotate (solo lectura)
  node dist/cli.mjs context VAULT [--topic TEMA] [--tag ETIQUETA ...] [--ref REFERENCIA]
  node dist/cli.mjs validate VAULT
  node dist/cli.mjs preview VAULT --change ARCHIVO_JSON
  node dist/cli.mjs preview VAULT --changes ARCHIVO_JSON

context incluye dependencias y efectos entre temas, etiquetas y conflictos.
validate devuelve código 1 si hay errores de estructura; bloqueos pendientes no son errores.
preview calcula efectos de una propuesta sin escribir archivos.
Código 2: argumentos inválidos, fallo de acceso o cambio no permitido.
`;

export async function runCli(args: string[]): Promise<{ output: unknown; exitCode: number }> {
  if (!args.length || args[0] === "--help" || args[0] === "help") {
    return { output: { help: CLI_HELP }, exitCode: 0 };
  }
  const [command, vaultPath, ...flags] = args;
  if (!["context", "validate", "preview"].includes(command ?? "") || !vaultPath || vaultPath.startsWith("--")) {
    throw new Error(CLI_HELP);
  }
  const query: ContextQuery = {};
  let changePath: string | undefined;
  let changesPath: string | undefined;
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index];
    const value = flags[index + 1];
    if (!value?.trim() || value.startsWith("--")) throw new Error(`Falta el valor de ${flag}.`);
    if (command === "context" && flag === "--topic" && query.topic === undefined) query.topic = value;
    else if (command === "context" && flag === "--tag") {
      const tags = tagsSchema.parse(value);
      if (tags.length !== 1) throw new Error("--tag necesita exactamente una etiqueta.");
      query.tags = [...(query.tags ?? []), ...tags];
    } else if (command === "context" && flag === "--ref" && query.ref === undefined) query.ref = value;
    else if (command === "preview" && flag === "--change" && changePath === undefined) changePath = value;
    else if (command === "preview" && flag === "--changes" && changesPath === undefined) changesPath = value;
    else throw new Error(`Opción no admitida o repetida: ${flag}.`);
  }
  if (command === "preview" && !changePath && !changesPath) throw new Error("preview necesita --change o --changes.");
  if (command === "preview" && changePath && changesPath) throw new Error("No combines --change y --changes.");
  const state = await readVault(vaultPath);
  const report = contextReport(state.notes, state.errors, query, state.vaultTags);
  if (command !== "preview") return { output: report, exitCode: report.ok ? 0 : 1 };
  if (!report.ok) return { output: report, exitCode: 1 };
  if (changesPath) {
    const parsed = z.array(changeSchema).parse(JSON.parse(await readFile(resolve(changesPath), "utf8")));
    if (new Set(parsed.map(change => change.id)).size !== parsed.length) {
      throw new Error("No admitas dos cambios contradictorios para la misma id.");
    }
    let working = state.notes;
    const steps: unknown[] = [];
    for (const change of parsed) {
      const candidates = working.filter(note => note.decision.id === change.id);
      if (candidates.length !== 1) throw new Error(`No existe una decisión única con ID ${change.id}.`);
      const current = candidates[0];
      if (!current) throw new Error(`No existe una decisión única con ID ${change.id}.`);
      if (change.revision !== undefined && change.revision !== current.decision.revision) {
        throw new Error(`La revisión esperada de ${change.id} es ${change.revision}, pero la actual es ${current.decision.revision}.`);
      }
      const revised = revise(current.decision, {
        answer: change.answer, status: change.status, reason: change.reason,
      }, working);
      working = working.map(note => note.path === current.path ? { ...note, decision: revised } : note);
      steps.push({ id: change.id, revision: revised.revision, answer: revised.answer, status: revised.status });
    }
    const after = contextReport(working, state.errors, {}, state.vaultTags);
    return {
      output: { format: "designnotate-preview-multiple-v1", ok: after.ok, writes: false, steps, context: after },
      exitCode: after.ok ? 0 : 1,
    };
  }
  if (!changePath) throw new Error("Falta el archivo del cambio.");
  const change = changeSchema.parse(JSON.parse(await readFile(resolve(changePath), "utf8")));
  const candidates = state.notes.filter(note => note.decision.id === change.id);
  const current = candidates[0];
  if (candidates.length !== 1 || !current) throw new Error(`No existe una decisión única con ID ${change.id}.`);
  if (change.revision !== undefined && change.revision !== current.decision.revision) {
    throw new Error(`La revisión esperada de ${change.id} es ${change.revision}, pero la actual es ${current.decision.revision}.`);
  }
  const revised = revise(current.decision, {
    answer: change.answer, status: change.status, reason: change.reason,
  }, state.notes);
  const impacts = changeImpact(current, revised, state.notes).map(impact => ({
    ...impact,
    topic: state.notes.find(note => note.path === impact.path)?.decision.topic,
    tags: state.notes.find(note => note.path === impact.path)?.tags ?? [],
  }));
  const after = contextReport(state.notes.map(note => note.path === current.path ? { ...note, decision: revised } : note),
    state.errors, { ids: [change.id] }, state.vaultTags);
  return {
    output: {
      format: "designnotate-preview-v1", ok: after.ok, writes: false,
      change: { id: change.id, topic: revised.topic, answer: revised.answer, status: revised.status, revision: revised.revision },
      impacts, context: after,
    },
    exitCode: after.ok ? 0 : 1,
  };
}
