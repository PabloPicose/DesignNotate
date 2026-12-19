import { describe, expect, it } from "vitest";
import { createDecision } from "./domain";
import { embedSchema, questionAnchor, questionSections } from "./document";

describe("documentos con preguntas", () => {
  it("genera bloques individuales con referencias nativas estables y orden de dependencias", () => {
    const parent = createDecision("red.activa", "Multijugador", "¿Habrá red?", "boolean", [], []);
    const child = createDecision("red.modo", "Multijugador", "¿Modo *especial*?", "text", [],
      [{ decision: parent.id, equals: true }]);
    const markdown = questionSections([
      { path: "Decisions/child.md", decision: child }, { path: "Decisions/parent.md", decision: parent },
    ], "Multijugador");
    expect(markdown.indexOf('id: "red.activa"')).toBeLessThan(markdown.indexOf('id: "red.modo"'));
    expect(markdown).toContain(`^${questionAnchor(parent.id)}`);
    expect(markdown).toContain("\\*especial\\*");
    expect(markdown.match(/```designnotate/g)).toHaveLength(2);
    expect(questionAnchor("a.b")).not.toBe(questionAnchor("a_b"));
    expect(questionAnchor("a.b")).toMatch(/^[a-zA-Z0-9-]+$/);
  });

  it("no mezcla selectores de tema e ID ni inserta preguntas de otro tema", () => {
    expect(embedSchema.safeParse({ topic: "Red", id: "red" }).success).toBe(false);
    expect(embedSchema.safeParse({}).success).toBe(false);
    expect(questionSections([{ path: "otra.md", decision: createDecision("otra", "Otro", "Otra", "text", [], []) }], "Red")).toBe("");
  });
});
