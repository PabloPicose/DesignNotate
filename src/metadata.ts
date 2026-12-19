import { z, ZodError } from "zod";
import { decisionSchema, referencesSchema } from "./domain";
import type { DecisionNote } from "./domain";

export const tagsSchema = z.union([
  z.array(z.string().trim().min(1)), z.string(), z.null(), z.undefined(),
]).transform(value => {
  const values = typeof value === "string" ? value.split(/[\s,]+/) : value ?? [];
  return [...new Set(values.map(tag => tag.trim().replace(/^#/, "")).filter(Boolean))];
}).refine(tags => tags.every(tag =>
  /^[\p{L}\p{N}_/-]+$/u.test(tag) && /[\p{L}_-]/u.test(tag) &&
  tag.split("/").every(part => part.length > 0)),
  "Usa etiquetas no numéricas, sin espacios, con segmentos no vacíos y signos _ - /.");

export function parseNoteMetadata(path: string, value: unknown): DecisionNote | undefined {
  if (value === null || value === undefined) return undefined;
  const metadata = z.record(z.string(), z.unknown()).parse(value);
  if (metadata.designnotate === undefined) return undefined;
  return {
    path,
    decision: decisionSchema.parse(metadata.designnotate),
    tags: tagsSchema.parse(metadata.tags),
    references: referencesSchema.parse(metadata.designnotate_refs ?? []),
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("\n");
  }
  return error instanceof Error ? error.message : String(error);
}
