// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, TFile } from "obsidian";
import type { SectionCache } from "obsidian";
import { analyze, createDecision, revise } from "./domain";
import type { Decision, DecisionNote } from "./domain";
import { embedSchema, questionAnchor } from "./document";
import { answerStatus } from "./impact";
import { PendingQuestions, unanswered } from "./pending";
import { DocumentQuestions } from "./embedded";
import type { DecisionRepository } from "./repository";

vi.mock("obsidian", async () => ({ ...await import("../tests/obsidian"), parseYaml: (await import("yaml")).parse }));
vi.mock("obsidian-dataview", () => ({ getAPI: vi.fn() }));

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function note(id: string, changes: Partial<Decision> = {}): DecisionNote {
  return {
    path: `Decisions/${id}.md`,
    decision: { ...createDecision(id, "Mapa", `¿${id}?`, "boolean", [], []), ...changes },
  };
}

function documentWith(...queries: string[]) {
  let source = "# Diseño\n";
  const sections: SectionCache[] = [];
  for (const query of queries) {
    const start = { offset: source.length, line: source.split("\n").length - 1, col: 0 };
    source += "```designnotate\n" + query + "\n```";
    const end = { offset: source.length, line: start.line + 2, col: 3 };
    sections.push({ type: "code", position: { start, end } });
    source += "\n\n";
  }
  return { source, sections };
}

function fixture(notes: DecisionNote[], ...queries: string[]) {
  const app = new App();
  const file = new TFile();
  file.path = "Doc.md";
  const { source, sections } = documentWith(...queries);
  vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(file);
  app.vault.cachedRead = vi.fn(async () => source);
  const anchor = questionAnchor("activa");
  vi.mocked(app.metadataCache.getFileCache).mockReturnValue({
    sections, blocks: { [anchor]: { id: anchor, position: sections[0]!.position } },
  });
  const repository: DecisionRepository = {
    load: async () => ({ notes, errors: [] }),
    create: vi.fn(),
    save: async (target, decision) => { target.decision = decision; },
  };
  const container = document.body.createDiv();
  const panel = new PendingQuestions(container, app, repository, file.path);
  return { app, repository, container, panel };
}

describe("panel de pendientes", () => {
  it("admite solo el selector independiente y distingue propuestas, bloqueos y preguntas no aplicables", async () => {
    expect(embedSchema.safeParse({ pending: true }).success).toBe(true);
    expect(embedSchema.safeParse({ pending: true, id: "x" }).success).toBe(false);
    const notes = [
      note("activa"), note("guardada", { answer: false, status: "accepted" }),
      note("espera", { applicable_when: [{ decision: "activa", equals: true }] }),
      note("descartada", { applicable_when: [{ decision: "guardada", equals: true }] }),
      note("borrador", { answer: false }), note("fuera", { topic: "Otro" }),
      note("omitida", { required: false, status: "accepted" }), note("antigua", { status: "superseded" }),
      note("revision", { review_when_changed: [{ decision: "activa", reason: "Revisar" }] }),
    ];
    const { panel, container } = fixture(notes, "pending: true", "id: activa", "topic: Mapa", "id: activa", "id: [");
    await panel.refresh();
    expect(container.querySelector("summary")?.textContent).toBe("3 sin responder · 1 solo propuesta · 1 bloqueada");
    expect([...container.querySelectorAll("a")].map(el => el.textContent)).toEqual([
      "¿activa?", "¿revision?Solo propuesta", "¿espera?Bloqueada",
    ]);
    const analysis = analyze(notes);
    expect(answerStatus(notes[1]!.decision, "available", analysis)).toBe("Contestada");
    expect(answerStatus(notes[1]!.decision, "needs-review", analysis)).toBe("Necesita revisión");
    expect(answerStatus(notes[4]!.decision, "available", analysis)).toBe("Borrador");
    expect(answerStatus(notes[6]!.decision, "available", analysis)).toBe("Omitida");
    const { source, sections } = documentWith("id: fuera");
    expect(unanswered(source, sections, notes, analysis).map(t => t.note.decision.id)).toEqual(["fuera"]);
  });

  it("abre el formulario local y elimina la pregunta tras guardar No sin reabrir el panel", async () => {
    const notes = [note("activa")];
    const { panel, app, container, repository } = fixture(notes, "id: activa");
    const form = new DocumentQuestions(document.body.createDiv(), app, repository, "Doc.md", { id: "activa" });
    await Promise.all([form.refresh(), panel.refresh()]);
    const row = document.querySelector<HTMLDetailsElement>(".designnotate-question-row")!;
    const scroll = vi.spyOn(row, "scrollIntoView");
    container.querySelector("a")!.click();
    expect(row.open).toBe(true);
    expect(scroll).toHaveBeenCalled();
    expect(app.workspace.openLinkText).not.toHaveBeenCalled();
    const details = container.querySelector("details")!;
    details.open = false;
    const target = notes[0]!;
    await repository.save(target, revise(target.decision, { answer: false, status: "accepted", reason: "" }, notes));
    await panel.refresh();
    expect(details.open).toBe(false);
    expect(details.textContent).toBe("Sin preguntas pendientes");
    expect(container.querySelectorAll("a")).toHaveLength(0);
    form.unload();
    panel.unload();
  });

  it("salta por ancla a preguntas que Obsidian todavía no ha renderizado y por línea sin ancla", async () => {
    const { panel, container, app } = fixture([note("activa"), note("otra")], "id: activa", "id: otra");
    await panel.refresh();
    const links = container.querySelectorAll("a");
    links[0]!.click();
    expect(app.workspace.openLinkText).toHaveBeenCalledWith(
      `Doc.md#^${questionAnchor("activa")}`, "Doc.md", false, undefined,
    );
    const row = document.body.createEl("details", { attr: { "data-decision-id": "activa" } });
    await vi.waitFor(() => expect(row.open).toBe(true));
    links[1]!.click();
    expect(app.workspace.openLinkText).toHaveBeenCalledWith("Doc.md", "Doc.md", false, { eState: { line: 5 } });
    panel.unload();
  });

  it("explica qué respuesta falta antes de aceptar y deja guardar la propuesta", async () => {
    const notes = [note("origen"), note("activa", { review_when_changed: [{ decision: "origen", reason: "Origen" }] })];
    const { app, repository } = fixture(notes, "id: activa");
    const el = document.body.createDiv();
    const form = new DocumentQuestions(el, app, repository, "Doc.md", { id: "activa" });
    await form.refresh();
    el.querySelector("details")!.open = true;
    await vi.waitFor(() => expect(el.textContent).toContain("resuelve primero «¿origen?»"));
    const buttons = [...el.querySelectorAll("button")];
    expect(buttons.find(button => button.textContent === "Guardar")?.disabled).toBe(true);
    expect(buttons.find(button => button.textContent === "Guardar propuesta")?.disabled).toBe(false);
    form.unload();
  });
});
