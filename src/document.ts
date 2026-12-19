import { z } from "zod";
import { orderedQuestions } from "./domain";
import type { DecisionNote } from "./domain";

export const questionSchema = z.union([
  z.strictObject({ topic: z.string().trim().min(1) }),
  z.strictObject({ id: z.string().trim().min(1) }),
]);
export const embedSchema = z.union([questionSchema, z.strictObject({ pending: z.literal(true) })]);
export type EmbedQuery = z.infer<typeof questionSchema>;

export function questionAnchor(id: string): string {
  // Hex keeps native block IDs valid and avoids collisions between dots, dashes and underscores.
  return `dn-${[...id].map(character => character.charCodeAt(0).toString(16).padStart(2, "0")).join("")}`;
}

export function questionTitle(decision: DecisionNote["decision"]): string {
  const title = decision.question.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>^]/g, "\\$&");
  return `**${title}** ^${questionAnchor(decision.id)}`;
}

export function questionSections(notes: readonly DecisionNote[], topic: string): string {
  return orderedQuestions(notes, topic).map(({ decision }) => {
    return `${questionTitle(decision)}\n\n\`\`\`designnotate\nid: ${JSON.stringify(decision.id)}\n\`\`\``;
  }).join("\n\n");
}
