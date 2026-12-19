// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "obsidian";
import { createDecision, decisionSchema, revise } from "./domain";
import type { Decision, DecisionNote } from "./domain";
import { QuestionnaireModal } from "./questionnaire";
import type { DecisionRepository } from "./repository";
import { notices } from "../tests/obsidian";

vi.mock("obsidian-dataview", () => ({ getAPI: vi.fn() }));
vi.mock("obsidian", () => import("../tests/obsidian"));

function note(decision: Decision): DecisionNote {
  return { path: `Decisions/${decision.id}.md`, decision };
}

function fixture(accepted = false) {
  let parent = createDecision("oficio", "oficios", "¿De qué trabajas?", "select", ["Informático", "Herrero"], []);
  let child = createDecision("herramienta", "oficios", "¿Cuál es tu herramienta principal?", "select", [], [], "", [
    { when: [{ decision: parent.id, equals: "Informático" }], options: ["VSCode", "NVIM"] },
    { when: [{ decision: parent.id, equals: "Herrero" }], options: ["Martillo", "Soldador"] },
  ]);
  if (accepted) {
    parent = revise(parent, { answer: "Informático", status: "accepted", reason: "" }, [note(parent), note(child)]);
    child = revise(child, { answer: "VSCode", status: "accepted", reason: "" }, [note(parent), note(child)]);
  }
  let notes = [note(child), note(parent)];
  const repository: DecisionRepository = {
    load: vi.fn(async () => ({
      notes: notes.map(item => note(decisionSchema.parse(JSON.parse(JSON.stringify(item.decision))))),
      errors: [],
    })),
    create: vi.fn(async () => {}),
    save: vi.fn<DecisionRepository["save"]>(async (current, decision) => {
      notes = notes.map(item => item.path === current.path ? { ...item, decision } : item);
    }),
  };
  const host = { app: new App(), refresh: vi.fn(async () => {}) };
  return {
    repository, host, notes: () => notes,
    changeExternally: () => {
      notes = notes.map(item => item.decision.id === parent.id
        ? { ...item, decision: revise(item.decision, { answer: "Herrero", status: "accepted", reason: "Cambio externo" }, notes) }
        : item);
    },
  };
}

function select(label: string) {
  const input = document.querySelector(`input[aria-label="${label}"]`);
  if (!(input instanceof HTMLInputElement)) throw new Error(`No existe la opción ${label}.`);
  input.click();
}

function press(text: string) {
  const button = [...document.querySelectorAll("button")].find(item => item.textContent === text);
  if (!button) throw new Error(`No existe el botón ${text}.`);
  button.click();
}

async function heading(question: string) {
  await vi.waitFor(() => expect(document.querySelector("h2")?.textContent).toContain(question));
  await vi.waitFor(() => expect(document.querySelector("fieldset")?.disabled).toBe(false));
}

beforeEach(() => {
  document.body.replaceChildren();
  notices.count = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

describe("recorrido interactivo", () => {
  it("mantiene resaltada solo la opción seleccionada al cambiar y restaurar el borrador", async () => {
    const context = fixture(true);
    new QuestionnaireModal(context.host, context.repository, "oficios").open();
    await heading("¿De qué trabajas?");
    expect(document.querySelector(".designnotate-required")).toBeNull();
    const selected = () => [...document.querySelectorAll(".designnotate-choice.is-selected")]
      .map(label => label.querySelector("input")?.getAttribute("aria-label"));
    expect(selected()).toEqual(["Informático"]);
    select("Herrero");
    expect(selected()).toEqual(["Herrero"]);
    press("Guardar");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Confirmar cambio"));
    press("Cancelar cambio");
    expect(selected()).toEqual(["Informático"]);
  });

  it("guarda sin motivo y no permite avanzar a preguntas todavía sin responder", async () => {
    const context = fixture();
    new QuestionnaireModal(context.host, context.repository, "oficios", "oficio").open();
    await heading("¿De qué trabajas?");
    expect(document.querySelector('[aria-label="Obligatoria"]')?.textContent).toBe("*");
    expect(document.querySelector("input")?.getAttribute("aria-required")).toBe("true");
    select("Informático");
    expect(document.body.textContent).toContain("VSCode, NVIM");
    press("Guardar");
    await vi.waitFor(() => expect(context.repository.save).toHaveBeenCalledTimes(1));
    expect([...document.querySelectorAll("button")].find(button => button.textContent === "Siguiente")?.disabled).toBe(true);
    press("Guardar y cerrar");
    await vi.waitFor(() => expect(document.querySelector(".modal")).toBeNull());
    new QuestionnaireModal(context.host, context.repository, "oficios", "herramienta").open();
    await heading("¿Cuál es tu herramienta principal?");
    expect(document.querySelector('input[aria-label="Martillo"]')).toBeNull();
    select("VSCode");
    press("Guardar y cerrar");
    await vi.waitFor(() => expect(document.querySelector(".modal")).toBeNull());
    expect(context.notes().find(item => item.decision.id === "herramienta")?.decision)
      .toMatchObject({ status: "accepted", answer: "VSCode", reason: "" });
    expect(notices.count).toBe(0);
  });

  it("muestra errores de respuesta obligatoria dentro del formulario, sin avisos flotantes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const context = fixture();
    new QuestionnaireModal(context.host, context.repository, "oficios", "oficio").open();
    await heading("¿De qué trabajas?");
    press("Guardar");
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent)
      .toContain("Selecciona o escribe una respuesta"));
    expect(context.repository.save).not.toHaveBeenCalled();
    expect(document.querySelector(".modal")).not.toBeNull();
    expect(notices.count).toBe(0);
  });

  it("anticipa cambios y permite cancelarlos sin guardar ni borrar respuestas", async () => {
    const context = fixture(true);
    new QuestionnaireModal(context.host, context.repository, "oficios").open();
    await heading("¿De qué trabajas?");
    select("Herrero");
    expect(document.body.textContent).toContain("Martillo, Soldador");
    expect(document.body.textContent).toContain("Respuesta anterior: VSCode");
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    expect(document.querySelector<HTMLDetailsElement>(".designnotate-impact-row")?.open).toBe(false);
    expect(document.querySelectorAll(".designnotate-impact-list")).toHaveLength(1);
    press("Guardar");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Confirmar cambio"));
    expect(context.repository.save).not.toHaveBeenCalled();
    press("Cancelar cambio");
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Informático"]')?.checked).toBe(true);
    expect(context.notes().find(item => item.decision.id === "herramienta")?.decision.answer).toBe("VSCode");
    expect(context.repository.save).not.toHaveBeenCalled();
  });

  it("confirma la nueva rama y conserva la herramienta antigua en el historial", async () => {
    const context = fixture(true);
    new QuestionnaireModal(context.host, context.repository, "oficios").open();
    await heading("¿De qué trabajas?");
    select("Herrero");
    press("Guardar");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Confirmar cambio"));
    press("Confirmar cambio");
    await vi.waitFor(() => expect(context.repository.save).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.querySelector("fieldset")?.disabled).toBe(false));
    press("Siguiente");
    await heading("¿Cuál es tu herramienta principal?");
    expect(document.querySelector('input[aria-label="VSCode"]')).toBeNull();
    expect(document.body.textContent).toContain("Respuesta anterior: VSCode");
    select("Martillo");
    press("Guardar y cerrar");
    await vi.waitFor(() => expect(document.querySelector(".modal")).toBeNull());
    const tool = context.notes().find(item => item.decision.id === "herramienta")?.decision;
    expect(tool?.answer).toBe("Martillo");
    expect(tool?.history.at(-1)?.answer).toBe("VSCode");
  });

  it("vuelve atrás conservando borradores y no revisa respuestas aceptadas sin cambios", async () => {
    const context = fixture(true);
    new QuestionnaireModal(context.host, context.repository, "oficios", "herramienta").open();
    await heading("¿Cuál es tu herramienta principal?");
    select("NVIM");
    press("Anterior");
    await heading("¿De qué trabajas?");
    press("Siguiente");
    await heading("¿Cuál es tu herramienta principal?");
    expect(document.querySelector<HTMLInputElement>('input[aria-label="NVIM"]')?.checked).toBe(true);
    expect(context.repository.save).not.toHaveBeenCalled();
    expect(context.notes().find(item => item.decision.id === "herramienta")?.decision.answer).toBe("VSCode");
  });

  it("revalida el diseño si cambia mientras se confirma el impacto", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const context = fixture(true);
    new QuestionnaireModal(context.host, context.repository, "oficios").open();
    await heading("¿De qué trabajas?");
    select("Herrero");
    press("Guardar");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Confirmar cambio"));
    context.changeExternally();
    press("Confirmar cambio");
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent)
      .toContain("El diseño cambió"));
    expect(context.repository.save).not.toHaveBeenCalled();
  });

  it("permite finalizar una pregunta opcional vacía y no la marca como obligatoria", async () => {
    const decision = createDecision("extra", "oficios", "Comentario", "text", [], [], "", [], false);
    let saved: Decision | undefined;
    const repository: DecisionRepository = {
      load: async () => ({ notes: [note(saved ?? decision)], errors: [] }),
      create: async () => {},
      save: async (_current, revised) => { saved = revised; },
    };
    new QuestionnaireModal({ app: new App(), refresh: async () => {} }, repository, "oficios", "extra").open();
    await heading("Comentario");
    expect(document.querySelector('[aria-label="Obligatoria"]')).toBeNull();
    press("Guardar y cerrar");
    await vi.waitFor(() => expect(document.querySelector(".modal")).toBeNull());
    expect(saved).toMatchObject({ status: "accepted", answer: null, reason: "" });
  });

  it("explica un recorrido vacío sin pedir respuestas ni mostrar errores", async () => {
    const context = fixture();
    new QuestionnaireModal(context.host, context.repository, "oficios").open();
    await vi.waitFor(() => expect(document.body.textContent).toContain("No hay preguntas respondidas"));
    expect(context.repository.save).not.toHaveBeenCalled();
    expect(notices.count).toBe(0);
  });

  it("navega por respuestas que dejaron de aplicar sin permitir editarlas", async () => {
    let parent = createDecision("activo", "red", "¿Activo?", "boolean", [], []);
    let child = createDecision("detalle", "red", "¿Detalle?", "text", [], [{ decision: parent.id, equals: true }]);
    parent = revise(parent, { answer: true, status: "accepted", reason: "" }, [note(parent), note(child)]);
    child = revise(child, { answer: "Anterior", status: "accepted", reason: "" }, [note(parent), note(child)]);
    parent = revise(parent, { answer: false, status: "accepted", reason: "" }, [note(parent), note(child)]);
    const repository: DecisionRepository = {
      load: async () => ({ notes: [note(child), note(parent)], errors: [] }),
      save: vi.fn(async () => {}), create: async () => {},
    };
    new QuestionnaireModal({ app: new App(), refresh: async () => {} }, repository, "red").open();
    await heading("¿Activo?");
    press("Siguiente");
    await vi.waitFor(() => expect(document.querySelector("h2")?.textContent).toContain("¿Detalle?"));
    expect(document.querySelector("fieldset")?.disabled).toBe(true);
    expect([...document.querySelectorAll("button")].find(button => button.textContent === "Guardar")?.disabled).toBe(true);
    press("Anterior");
    await heading("¿Activo?");
    expect(repository.save).not.toHaveBeenCalled();
  });
});
