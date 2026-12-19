import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { contextReport } from "../src/context";
import type { ContextQuery, SourceError } from "../src/context";
import { changeImpact, revise } from "../src/domain";
import type { DecisionNote } from "../src/domain";
import { errorMessage, parseNoteMetadata, tagsSchema } from "../src/metadata";

const changeSchema = z.strictObject({
  id: z.string().min(1),
  answer: z.union([z.boolean(), z.string(), z.null()]),
  status: z.enum(["proposed", "accepted"]).default("proposed"),
  reason: z.string().default(""),
});

export async function readVault(vaultPath: string) {
  const vault = resolve(vaultPath);
  if (!(await stat(vault)).isDirectory()) throw new Error("El vault debe ser un directorio existente.");
  const root = join(vault, "Decisions");
  const notes: DecisionNote[] = [];
  const errors: SourceError[] = [];
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const absolute = join(directory, entry.name);
      const path = relative(vault, absolute).split("\\").join("/");
      if (entry.isSymbolicLink()) {
        errors.push({ path, message: "No se siguen enlaces simbólicos dentro de Decisions." });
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
  const rootEntry = (await readdir(vault, { withFileTypes: true })).find(entry => entry.name === "Decisions");
  if (!rootEntry) return { notes, errors };
  if (rootEntry.isSymbolicLink()) {
    errors.push({ path: "Decisions", message: "Decisions no puede ser un enlace simbólico." });
  } else if (!rootEntry.isDirectory()) {
    errors.push({ path: "Decisions", message: "Decisions debe ser un directorio." });
  } else await visit(root);
  return { notes, errors };
}

export const CLI_HELP = `Designnotate (solo lectura)
  node dist/cli.mjs context VAULT [--topic TEMA] [--tag ETIQUETA ...]
  node dist/cli.mjs validate VAULT
  node dist/cli.mjs preview VAULT --change ARCHIVO_JSON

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
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index];
    const value = flags[index + 1];
    if (!value?.trim() || value.startsWith("--")) throw new Error(`Falta el valor de ${flag}.`);
    if (command === "context" && flag === "--topic" && query.topic === undefined) query.topic = value;
    else if (command === "context" && flag === "--tag") {
      const tags = tagsSchema.parse(value);
      if (tags.length !== 1) throw new Error("--tag necesita exactamente una etiqueta.");
      query.tags = [...(query.tags ?? []), ...tags];
    } else if (command === "preview" && flag === "--change" && changePath === undefined) changePath = value;
    else throw new Error(`Opción no admitida o repetida: ${flag}.`);
  }
  if (command === "preview" && !changePath) throw new Error("preview necesita --change ARCHIVO_JSON.");
  const state = await readVault(vaultPath);
  const report = contextReport(state.notes, state.errors, query);
  if (command !== "preview") return { output: report, exitCode: report.ok ? 0 : 1 };
  if (!report.ok) return { output: report, exitCode: 1 };
  if (!changePath) throw new Error("Falta el archivo del cambio.");
  const change = changeSchema.parse(JSON.parse(await readFile(resolve(changePath), "utf8")));
  const candidates = state.notes.filter(note => note.decision.id === change.id);
  const current = candidates[0];
  if (candidates.length !== 1 || !current) throw new Error(`No existe una decisión única con ID ${change.id}.`);
  const revised = revise(current.decision, {
    answer: change.answer, status: change.status, reason: change.reason,
  }, state.notes);
  const impacts = changeImpact(current, revised, state.notes).map(impact => ({
    ...impact,
    topic: state.notes.find(note => note.path === impact.path)?.decision.topic,
    tags: state.notes.find(note => note.path === impact.path)?.tags ?? [],
  }));
  const after = contextReport(state.notes.map(note => note.path === current.path ? { ...note, decision: revised } : note),
    state.errors, { ids: [change.id] });
  return {
    output: {
      format: "designnotate-preview-v1", ok: after.ok, writes: false,
      change: { id: change.id, topic: revised.topic, answer: revised.answer, status: revised.status, revision: revised.revision },
      impacts, context: after,
    },
    exitCode: after.ok ? 0 : 1,
  };
}
