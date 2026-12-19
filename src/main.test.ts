// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, WorkspaceLeaf } from "obsidian";
import type { MarkdownPostProcessorContext, MarkdownRenderChild, PluginManifest } from "obsidian";
import DesignnotatePlugin from "./main";
import { createDecision } from "./domain";
import { ObsidianDecisionRepository } from "./repository";
import { DecisionView, VIEW_TYPE } from "./ui";

vi.mock("obsidian", async () => ({ ...await import("../tests/obsidian"), parseYaml: (await import("yaml")).parse }));
vi.mock("obsidian-dataview", () => ({ getAPI: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete window.designnotate;
});

async function start() {
  const app = new App();
  const leaf = { setViewState: vi.fn() };
  const getLeavesOfType = vi.fn((): unknown[] => []);
  const revealLeaf = vi.fn();
  Object.assign(app.workspace, { getLeavesOfType, revealLeaf, getLeaf: () => leaf });
  const plugin = new DesignnotatePlugin(app, {} as PluginManifest);
  const load = vi.spyOn(ObsidianDecisionRepository.prototype, "load").mockResolvedValue({
    notes: [{ path: "Decisions/a.md", decision: createDecision("a", "Tema", "¿Activar?", "boolean", [], []) }],
    errors: [],
  });
  await plugin.onload();
  return { app, plugin, load, leaf, getLeavesOfType, revealLeaf };
}

describe("ciclo del plugin", () => {
  it("registra comandos, expone contexto y reutiliza la vista al abrirla de nuevo", async () => {
    const { plugin, leaf, getLeavesOfType, revealLeaf } = await start();
    expect((await window.designnotate?.context())?.total_decisions).toBe(1);
    const [type, factory] = vi.mocked(plugin.registerView).mock.calls[0]!;
    expect(type).toBe(VIEW_TYPE);
    const view = factory(new WorkspaceLeaf());
    expect(view).toBeInstanceOf(DecisionView);
    expect(view.getViewType()).toBe(VIEW_TYPE);
    expect(view.getDisplayText()).toBe("Designnotate");
    expect(view.getIcon()).toBe("list-tree");
    const commands = vi.mocked(plugin.addCommand).mock.calls.map(([command]) => command);
    expect(commands.map(command => command.id)).toEqual(["open-decisions", "insert-topic-questions"]);
    commands[0]?.callback?.();
    await vi.waitFor(() => expect(revealLeaf).toHaveBeenCalledWith(leaf));
    getLeavesOfType.mockReturnValue([leaf]);
    commands[0]?.callback?.();
    expect(leaf.setViewState).toHaveBeenCalledTimes(1);
    expect(revealLeaf).toHaveBeenCalledTimes(2);
    plugin.unload();
    expect(window.designnotate).toBeUndefined();
  });

  it("agrupa avisos, retira bloques cerrados y cancela el refresco pendiente al descargar", async () => {
    vi.useFakeTimers();
    const invalidate = vi.spyOn(ObsidianDecisionRepository.prototype, "invalidate");
    const { plugin, app, load, getLeavesOfType } = await start();
    const [, processBlock] = vi.mocked(plugin.registerMarkdownCodeBlockProcessor).mock.calls[0]!;
    const container = document.createElement("div");
    const children: MarkdownRenderChild[] = [];
    const context = { sourcePath: "Doc.md", addChild(child: MarkdownRenderChild) { children.push(child); child.load(); } };
    await processBlock("id: a", container, context as MarkdownPostProcessorContext);
    expect(container.textContent).toContain("¿Activar?");
    const view = new DecisionView(new WorkspaceLeaf(), new ObsidianDecisionRepository(app));
    getLeavesOfType.mockReturnValue([{ view }]);
    const refresh = vi.spyOn(view, "refresh");
    const changed = vi.mocked(app.vault.on).mock.calls.find(call => String(call[0]) === "modify")?.[1];
    if (typeof changed !== "function") throw new Error("Falta el evento modify.");
    const notify = changed as () => void;
    notify();
    notify();
    expect(invalidate).toHaveBeenCalledTimes(2);
    await vi.runAllTimersAsync();
    expect(refresh).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(3);
    children[0]?.unload();
    notify();
    await vi.runAllTimersAsync();
    expect(load).toHaveBeenCalledTimes(4);
    notify();
    plugin.unload();
    await vi.runAllTimersAsync();
    expect(load).toHaveBeenCalledTimes(4);
  });
});
