// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, TFile, WorkspaceLeaf } from "obsidian";
import { createDecision } from "./domain";
import type { DecisionNote } from "./domain";
import { DocumentQuestions, insertTopicQuestions } from "./embedded";
import { questionAnchor } from "./document";
import { DecisionView } from "./ui";
import type { DecisionRepository } from "./repository";
import { openedSuggestion } from "../tests/obsidian";

vi.mock("obsidian", () => import("../tests/obsidian"));
vi.mock("obsidian-dataview", () => ({ getAPI: vi.fn() }));

beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => { vi.restoreAllMocks(); });

function repositoryFixture() {
  let decision = createDecision("red.activa", "Multijugador", "¿Habrá red?", "boolean", [], []);
  const repository: DecisionRepository = {
    load: vi.fn(async () => ({ notes: [{ path: "Decisions/red.md", decision, tags: ["juego/red"] }], errors: [] })),
    create: async () => {},
    save: vi.fn<DecisionRepository["save"]>(async (_current, revised) => { decision = revised; }),
  };
  return { repository, decision: () => decision };
}
function press(container: HTMLElement, text: string) {
  const button = [...container.querySelectorAll("button")].find(item => item.textContent === text);
  if (!button) throw new Error(`No existe ${text}.`);
  button.click();
}

describe("preguntas en el documento", () => {
  it.each(["Guardar", "Guardar propuesta"])("responde inline con %s sin abrir ni cerrar un modal", async action => {
    const context = repositoryFixture();
    const container = document.createElement("div");
    document.body.append(container);
    const child = new DocumentQuestions(container, new App(), context.repository, "Multijugador.md", { topic: "Multijugador" });
    child.load();
    await vi.waitFor(() => expect(container.querySelectorAll(".designnotate-question-row")).toHaveLength(1));
    const row = container.querySelector("details");
    if (!row) throw new Error("Falta la fila.");
    expect(row.open).toBe(false);
    expect(row.querySelector(".designnotate-badge")?.textContent).toBe("Sin responder");
    expect(row.querySelector('[aria-label="Obligatoria"]')).not.toBeNull();
    row.open = true;
    await vi.waitFor(() => expect(container.querySelector('input[aria-label="Sí"]')).not.toBeNull());
    const yes = container.querySelector('input[aria-label="Sí"]');
    if (!(yes instanceof HTMLInputElement)) throw new Error("Falta la respuesta.");
    yes.click();
    press(container, action);
    await vi.waitFor(() => expect(context.decision().answer).toBe(true));
    expect(context.decision().status).toBe(action === "Guardar" ? "accepted" : "proposed");
    expect(document.querySelector(".modal")).toBeNull();
    expect(container.querySelectorAll("button").length).toBeGreaterThan(0);
    row.open = false;
    await vi.waitFor(() => expect(container.querySelector("fieldset")).toBeNull());
    row.open = true;
    await vi.waitFor(() => expect(container.querySelector<HTMLInputElement>('input[aria-label="Sí"]')?.checked).toBe(true));
    child.unload();
  });

  it("mantiene independientes los controles de una pregunta insertada en dos lugares", async () => {
    const context = repositoryFixture();
    const containers = [document.createElement("div"), document.createElement("div")];
    document.body.append(...containers);
    const children = containers.map(container =>
      new DocumentQuestions(container, new App(), context.repository, "doc.md", { id: "red.activa" }));
    children.forEach(child => { child.load(); });
    await vi.waitFor(() => expect(document.querySelectorAll("details")).toHaveLength(2));
    document.querySelectorAll("details").forEach(row => { row.open = true; });
    await vi.waitFor(() => expect(document.querySelectorAll('input[aria-label="Sí"]')).toHaveLength(2));
    const yes = containers[0]?.querySelector('input[aria-label="Sí"]');
    const no = containers[1]?.querySelector('input[aria-label="No"]');
    if (!(yes instanceof HTMLInputElement) || !(no instanceof HTMLInputElement)) throw new Error("Faltan las respuestas.");
    yes.click(); no.click();
    expect(yes.checked).toBe(true);
    expect(no.checked).toBe(true);
    expect(context.repository.save).not.toHaveBeenCalled();
    children.forEach(child => { child.unload(); });
  });

  it("inserta preguntas al final sin reemplazar el documento ni guardar respuestas", async () => {
    const context = repositoryFixture();
    const editor = { getValue: () => "Texto existente", lastLine: () => 2, getLine: () => "Texto existente", replaceRange: vi.fn() };
    await insertTopicQuestions(new App(), context.repository, editor);
    const suggestion = openedSuggestion.mock.lastCall?.[0];
    expect(suggestion).toBeDefined();
    suggestion?.onChooseSuggestion("Multijugador");
    expect(editor.replaceRange).toHaveBeenCalledWith(
      expect.stringContaining(`^${questionAnchor("red.activa")}`), { line: 2, ch: 15 },
    );
    expect(editor.replaceRange).toHaveBeenCalledWith(
      expect.stringContaining('```designnotate\nid: "red.activa"'), { line: 2, ch: 15 },
    );
    expect(editor.replaceRange.mock.calls[0]?.[0]).toContain("pending: true");
    editor.getValue = () => "```designnotate\npending: true\n```";
    suggestion?.onChooseSuggestion("Multijugador");
    expect(editor.replaceRange.mock.calls[1]?.[0]).not.toContain("pending: true");
    expect(context.repository.save).not.toHaveBeenCalled();
  });

  it.each([true, false])("copia una referencia válida con ancla nativa=%s", async anchored => {
    const context = repositoryFixture();
    const app = new App();
    const file = new TFile();
    file.path = "Multijugador.md";
    const anchor = questionAnchor("red.activa");
    vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(file);
    if (anchored) vi.mocked(app.metadataCache.getFileCache).mockReturnValue({
      blocks: { [anchor]: {
        id: anchor, position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 0, offset: 0 } },
      } },
    });
    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const container = document.createElement("div");
    document.body.append(container);
    const child = new DocumentQuestions(container, app, context.repository, file.path, { id: "red.activa" });
    child.load();
    await vi.waitFor(() => expect(container.querySelector("details")).not.toBeNull());
    const row = container.querySelector("details");
    if (!row) throw new Error("Falta la fila.");
    row.open = true;
    await vi.waitFor(() => expect(container.textContent).toContain("Copiar enlace"));
    expect(clipboard).not.toHaveBeenCalled();
    press(container, "Copiar enlace");
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith(
      anchored ? `[[Multijugador.md#^${anchor}]]` : "[[Decisions/red.md]]",
    ));
    child.unload();
  });

  it("no pierde borradores al actualizar los estados por un cambio externo", async () => {
    const context = repositoryFixture();
    const container = document.createElement("div");
    document.body.append(container);
    const child = new DocumentQuestions(container, new App(), context.repository, "doc.md", { id: "red.activa" });
    child.load();
    await vi.waitFor(() => expect(container.querySelector("details")).not.toBeNull());
    const row = container.querySelector("details");
    if (!row) throw new Error("Falta la fila.");
    row.open = true;
    await vi.waitFor(() => expect(container.querySelector("input")).not.toBeNull());
    const yes = container.querySelector('input[aria-label="Sí"]');
    if (!(yes instanceof HTMLInputElement)) throw new Error("Falta Sí.");
    yes.click();
    yes.focus();
    await child.refresh();
    expect(yes.isConnected).toBe(true);
    expect(yes.checked).toBe(true);
    expect(document.activeElement).toBe(yes);
    expect(context.repository.save).not.toHaveBeenCalled();
    child.unload();
  });

  it("ordena las filas por dependencias y muestra errores aunque no haya preguntas", async () => {
    const parent = createDecision("red", "Multijugador", "¿Red?", "boolean", [], []);
    const dependent = createDecision("modo", "Multijugador", "¿Modo?", "text", [], [{ decision: parent.id, equals: true }]);
    const repository: DecisionRepository = {
      load: vi.fn(async () => ({ notes: [
        { path: "modo.md", decision: dependent }, { path: "red.md", decision: parent },
      ], errors: [] })), create: async () => {}, save: async () => {},
    };
    const container = document.createElement("div");
    const child = new DocumentQuestions(container, new App(), repository, "doc.md", { topic: "Multijugador" });
    child.load();
    await vi.waitFor(() => expect(container.querySelectorAll(".designnotate-row-title")).toHaveLength(2));
    expect([...container.querySelectorAll(".designnotate-row-title")].map(title => title.textContent)).toEqual(["¿Red?*", "¿Modo?"]);
    vi.mocked(repository.load).mockResolvedValue({ notes: [], errors: [{ path: "rota.md", message: "YAML inválido" }] });
    await child.refresh();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("YAML inválido");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("No hay preguntas");
    child.unload();
  });

  it("agrupa la vista general por tema en filas cerradas en lugar de tarjetas completas", async () => {
    const first = createDecision("red", "Multijugador", "¿Red?", "boolean", [], []);
    const second = createDecision("modelo", "Modelos", "¿Modelo?", "boolean", [], []);
    const notes: DecisionNote[] = [
      { path: "red.md", decision: first }, { path: "modelo.md", decision: second },
    ];
    const repository: DecisionRepository = { load: async () => ({ notes, errors: [] }), create: async () => {}, save: async () => {} };
    const view = new DecisionView(new WorkspaceLeaf(), repository);
    await view.onOpen();
    expect(view.contentEl.querySelectorAll(".designnotate-question-row")).toHaveLength(1);
    expect(view.contentEl.querySelector("details")?.open).toBe(false);
    const select = view.contentEl.querySelector("select");
    if (!select) throw new Error("Falta el tema.");
    select.value = "Multijugador";
    select.dispatchEvent(new Event("change"));
    expect(view.contentEl.querySelector(".designnotate-row-title")?.textContent).toBe("¿Red?");
  });
});

it("mantiene los duplicados visibles y retira la fila que se elimina al resolverlos", async () => {
  const { repository, decision } = repositoryFixture();
  const container = document.createElement("div");
  const child = new DocumentQuestions(container, new App(), repository, "doc.md", { id: decision().id });
  vi.mocked(repository.load).mockResolvedValueOnce({
    notes: ["Decisions/red.md", "Decisions/otra.md"].map(path => ({ path, decision: decision() })), errors: [],
  });
  await child.refresh();
  expect(container.querySelectorAll("details")).toHaveLength(2);
  await child.refresh();
  expect(container.querySelectorAll("details")).toHaveLength(1);
  vi.mocked(repository.load).mockResolvedValueOnce({ notes: [], errors: [] });
  await child.refresh();
  expect(container.querySelectorAll("details")).toHaveLength(0);
  expect(container.textContent).toContain("No hay preguntas");
});

it("muestra la respuesta bajo el título generado y conserva la pregunta si el título cambia", async () => {
  const app = new App();
  const file = new TFile();
  file.path = "Diseño.md";
  vi.mocked(app.vault.getAbstractFileByPath).mockReturnValue(file);
  const decision = { ...createDecision("activa", "Mapa", "¿Activar?", "boolean", [], []), status: "accepted" as const, answer: false };
  const id = questionAnchor(decision.id);
  const source = `**¿Activar?** ^${id}`;
  vi.mocked(app.metadataCache.getFileCache).mockReturnValue({
    blocks: { [id]: { id, position: {
      start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: source.length, offset: source.length },
    } } },
  });
  const readDocument = vi.fn(async () => source);
  const repository: DecisionRepository = {
    load: async () => ({ notes: [{ path: "activa.md", decision }], errors: [], readDocument }),
    create: vi.fn(), save: vi.fn(),
  };
  const container = document.createElement("div");
  const child = new DocumentQuestions(container, app, repository, file.path, { id: decision.id });
  await child.refresh();
  expect(container.querySelector(".designnotate-row-title")?.textContent).toBe("No");
  expect(container.querySelector("summary")?.getAttribute("aria-label")).toContain("¿Activar?");
  expect(container.querySelector(".designnotate-required")).toBeNull();
  readDocument.mockResolvedValue("# Otro título");
  await child.refresh();
  expect(container.querySelector(".designnotate-row-title")?.textContent).toBe("¿Activar?");
  child.unload();
});
