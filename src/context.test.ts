import { describe, expect, it } from "vitest";
import { contextReport } from "./context";
import { createDecision, revise } from "./domain";
import type { Decision, DecisionNote } from "./domain";
import { parseNoteMetadata, tagsSchema } from "./metadata";

function topicFixture(): DecisionNote[] {
  const note = (decision: Decision, tags: string[]): DecisionNote => ({
    path: `Decisions/${decision.id}.md`, decision, tags,
  });
  let multiplayer = createDecision("red.multijugador", "Multijugador", "¿Habrá multijugador?", "boolean", [], []);
  let models = createDecision("ia.modo", "Uso de modelos", "¿Dónde se ejecutan los modelos?", "select", ["Local", "Remoto"],
    [{ decision: multiplayer.id, equals: true }]);
  let classes = createDecision("cpp.clase", "Decisión de clases de C++", "¿Qué interfaz usamos?", "text", [],
    [{ decision: models.id, equals: "Local" }]);
  multiplayer = revise(multiplayer, { answer: true, status: "accepted", reason: "" }, [note(multiplayer, [])]);
  models = revise(models, { answer: "Local", status: "accepted", reason: "" },
    [note(multiplayer, []), note(models, [])]);
  classes = revise(classes, { answer: "InferencePort", status: "accepted", reason: "" },
    [note(multiplayer, []), note(models, []), note(classes, [])]);
  return [note(multiplayer, ["juego/red"]), note(models, ["ia/modelos", "red"]), note(classes, ["cpp/clases"])];
}

describe("contexto para una IA externa", () => {
  it("consulta por tema y etiqueta conservando dependencias y efectos de otros temas", () => {
    const notes = topicFixture();
    const report = contextReport(notes, [], { topic: "Uso de modelos", tags: ["#ia"] });
    expect(report.selection.matched).toEqual(["Decisions/ia.modo.md"]);
    expect(report.decisions.map(item => item.id)).toEqual(["red.multijugador", "ia.modo", "cpp.clase"]);
    expect(report.decisions.find(item => item.id === "red.multijugador")?.roles).toContain("dependency");
    expect(report.decisions.find(item => item.id === "cpp.clase")?.roles).toContain("dependent");
    expect(report.tag_index.find(item => item.tag === "ia/modelos")?.topics).toEqual(["Uso de modelos"]);
    expect(report.decisions.find(item => item.id === "ia.modo")?.dependencies[0]?.candidates[0]?.topic).toBe("Multijugador");
    expect(report.ok).toBe(true);
  });

  it("explica revisiones pendientes entre temas y no considera vigentes las respuestas afectadas", () => {
    const notes = topicFixture();
    const parent = notes[0];
    if (!parent) throw new Error("Falta la raíz.");
    const revised = revise(parent.decision, { answer: true, status: "accepted", reason: "Nueva restricción de red." }, notes);
    const updated = notes.map(note => note.path === parent.path ? { ...note, decision: revised } : note);
    const report = contextReport(updated, [], { topic: "Decisión de clases de C++" });
    expect(report.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "stale-dependency", topic: "Uso de modelos", related_ids: ["red.multijugador"], approval_required: true }),
      expect.objectContaining({ code: "blocked-dependency", topic: "Decisión de clases de C++" }),
    ]));
    expect(report.decisions.find(item => item.id === "ia.modo")?.usable).toBe(false);
    expect(report.needs_attention).toBe(true);
    expect(report.conflicts[0]?.resolution.join(" ")).toContain("autorización");
  });

  it("no oculta errores globales al consultar otro tema y propone reparar la referencia", () => {
    const notes = topicFixture();
    const broken = createDecision("otra", "Otro tema", "Otra pregunta", "text", [],
      [{ decision: "ausente", equals: true }]);
    const report = contextReport([...notes, { path: "Decisions/otra.md", decision: broken }], [],
      { topic: "Multijugador" });
    expect(report.ok).toBe(false);
    expect(report.conflicts).toContainEqual(expect.objectContaining({
      code: "missing-dependency", related_ids: ["ausente"], topic: "Otro tema",
    }));
    expect(report.decisions.some(item => item.id === "otra")).toBe(true);
  });

  it("normaliza etiquetas YAML compartidas con Dataview sin aceptar valores inválidos", () => {
    const decision = topicFixture()[0]?.decision;
    const parsed = parseNoteMetadata("Decisions/red.md", { designnotate: decision, tags: "#ia/modelos, red #ia/modelos" });
    expect(parsed?.tags).toEqual(["ia/modelos", "red"]);
    expect(tagsSchema.safeParse(["dos palabras"]).success).toBe(false);
    expect(parseNoteMetadata("nota.md", { tags: ["normal"] })).toBeUndefined();
    expect(contextReport([], [], { tags: ["ausente"] })).toMatchObject({
      ok: true, selection: { matched: [] }, decisions: [], conflicts: [], topics: [],
    });
  });
});
