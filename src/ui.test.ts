// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLeaf } from "obsidian";
import { createDecision, revise } from "./domain";
import { DecisionView } from "./ui";
import type { DecisionRepository, VaultState } from "./repository";

vi.mock("obsidian", () => import("../tests/obsidian"));
vi.mock("obsidian-dataview", () => ({ getAPI: vi.fn() }));

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function fixture() {
  const parent = createDecision("mapa", "Mapa", "¿Activar?", "boolean", [], []);
  const path = "Decisions/mapa.md";
  const accepted = revise(parent, { answer: false, status: "accepted", reason: "Más tarde" }, [{ path, decision: parent }]);
  const state: VaultState = {
    notes: [
      { path, decision: accepted, tags: ["ciudades"], references: [
        { kind: "note", path: "Diseño.md", heading: "Plano" },
        { kind: "requirement", id: "V04-T85" },
        { kind: "test", root: "tests", path: "city.gd", symbol: "test_city" },
      ] },
      { path: "Decisions/otra.md", decision: createDecision("otra", "Mapa", "¿Cuándo?", "text", [], []) },
    ], errors: [],
  };
  const load = vi.fn(async () => state);
  const create = vi.fn<DecisionRepository["create"]>(async () => {});
  const view = new DecisionView(new WorkspaceLeaf(), { load, create, save: vi.fn() });
  document.body.append(view.contentEl);
  return { view, load, create, state };
}
function press(label: string) {
  const button = [...document.querySelectorAll("button")].find(item => item.textContent === label);
  if (!button) throw new Error(`Falta ${label}`);
  button.click();
}
function fill(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input"));
}

describe("vista de decisiones", () => {
  it("filtra por etiquetas y vigencia, muestra historial y conserva false en el informe", async () => {
    const { view } = fixture();
    await view.onOpen();
    const el = view.contentEl;
    const search = el.querySelector<HTMLInputElement>("input[type=search]")!;
    fill(search, "#CIUDADES");
    expect(el.querySelectorAll(".designnotate-question-row")).toHaveLength(1);
    expect(el.textContent).toContain("Respuesta conservada: No");
    expect(el.querySelector(".designnotate-badge")?.textContent).toBe("✓ Contestada");
    expect(el.textContent).toContain("Historial");
    expect(el.textContent).toContain("Diseño.md#Plano");
    expect(el.textContent).toContain("tests/city.gd#test_city");
    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    press("Copiar informe IA");
    expect(clipboard).toHaveBeenCalledWith(expect.stringContaining("respuesta=false"));
    expect(clipboard).toHaveBeenCalledWith(expect.stringContaining("V04-T85"));
    press("Abrir nota");
    expect(view.app.workspace.openLinkText).toHaveBeenCalledWith("Decisions/mapa.md", "");
    fill(search, "");
    press("Solo vigentes");
    await vi.waitFor(() => expect(el.querySelectorAll(".designnotate-question-row")).toHaveLength(1));
    expect(el.textContent).not.toContain("¿Cuándo?");
    press("Formulario");
    await vi.waitFor(() => expect(document.querySelector(".modal fieldset")).not.toBeNull());
  });

  it("permite corregir las condiciones antes de crear una propuesta de selección con etiquetas", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { view, create } = fixture();
    await view.onOpen();
    press("Nueva decisión");
    const dialog = document.querySelector<HTMLElement>(".modal")!;
    const inputs = dialog.querySelectorAll<HTMLInputElement>("input");
    fill(inputs[0]!, "ciudad.tipo");
    fill(inputs[1]!, "Mapa");
    fill(inputs[2]!, "ciudades, mapa");
    fill(inputs[3]!, "¿Tipo?");
    fill(dialog.querySelector("select")!, "select");
    const fields = dialog.querySelectorAll("textarea");
    fill(fields[0]!, "Puerto\nInterior");
    fill(fields[2]!, "[");
    press("Crear propuesta");
    await vi.waitFor(() => expect(dialog.querySelector("[role=alert]")?.textContent).not.toBe(""));
    expect(create).not.toHaveBeenCalled();
    fill(fields[2]!, "[]");
    press("Crear propuesta");
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      id: "ciudad.tipo", status: "proposed", answer: null, options: ["Puerto", "Interior"],
    }), ["ciudades", "mapa"]);
  });

  it("ofrece reintento y descarta respuestas que llegan después de cerrar la vista", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { view, load, state } = fixture();
    load.mockRejectedValueOnce(new Error("Dataview no disponible"));
    await view.onOpen();
    expect(view.contentEl.textContent).toContain("Dataview no disponible");
    press("Actualizar");
    await vi.waitFor(() => expect(view.contentEl.textContent).toContain("¿Activar?"));
    let finish!: (value: VaultState) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = view.refresh();
    await view.onClose();
    finish({ ...state, notes: [] });
    await pending;
    expect(view.contentEl.textContent).toContain("¿Activar?");
  });
});
