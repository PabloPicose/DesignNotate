import { parseYaml, Plugin } from "obsidian";
import { ObsidianDecisionRepository } from "./repository";
import { DecisionView, report, VIEW_TYPE } from "./ui";
import { DocumentQuestions, insertTopicQuestions } from "./embedded";
import { PendingQuestions } from "./pending";
import { embedSchema } from "./document";
import { errorMessage } from "./metadata";
import { contextReport } from "./context";
import type { ContextQuery } from "./context";

interface DesignnotateLocalApi {
  context(query?: ContextQuery): Promise<ReturnType<typeof contextReport>>;
}

declare global {
  interface Window {
    designnotate?: DesignnotateLocalApi;
  }
}

export default class DesignnotatePlugin extends Plugin {
  onunload(): void {
    delete window.designnotate;
  }

  async onload(): Promise<void> {
    const repository = new ObsidianDecisionRepository(this.app);
    const blocks = new Set<DocumentQuestions | PendingQuestions>();
    window.designnotate = {
      context: async (query: ContextQuery = {}) => {
        const state = await repository.load();
        return contextReport(state.notes, state.errors, query, state.vaultTags ?? []);
      },
    };
    this.registerView(VIEW_TYPE, leaf => new DecisionView(leaf, repository));
    this.addRibbonIcon("list-tree", "Abrir Designnotate", () => { void this.openView().catch(report); });
    this.addCommand({
      id: "open-decisions",
      name: "Abrir decisiones de diseño",
      callback: () => { void this.openView().catch(report); },
    });
    this.addCommand({
      id: "insert-topic-questions",
      name: "Insertar preguntas de un tema en el documento",
      editorCallback: editor => { void insertTopicQuestions(this.app, repository, editor).catch(report); },
    });
    this.registerMarkdownCodeBlockProcessor("designnotate", (source, element, context) => {
      try {
        const query = embedSchema.parse(parseYaml(source));
        const child = "pending" in query
          ? new PendingQuestions(element, this.app, repository, context.sourcePath)
          : new DocumentQuestions(element, this.app, repository, context.sourcePath, query);
        child.register(() => { blocks.delete(child); });
        blocks.add(child);
        context.addChild(child);
      } catch (error) {
        console.error("Designnotate: bloque", error);
        element.createEl("p", { text: errorMessage(error), cls: "designnotate-error", attr: { role: "alert" } });
      }
    });
    // A single edit can trigger vault, metadata and Dataview events in succession.
    let timer: number | undefined;
    const render = () => {
      timer = undefined;
      for (const child of blocks) void child.refresh();
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        if (leaf.view instanceof DecisionView) void leaf.view.refresh("display");
      }
    };
    const refresh = () => {
      repository.invalidate();
      if (timer === undefined) timer = window.setTimeout(render, 60);
    };
    this.register(() => {
      window.clearTimeout(timer);
      blocks.clear();
      repository.invalidate();
    });
    this.registerEvent(this.app.metadataCache.on("dataview:index-ready", refresh));
    this.registerEvent(this.app.metadataCache.on("dataview:metadata-change", refresh));
    this.registerEvent(this.app.metadataCache.on("changed", refresh));
    this.registerEvent(this.app.vault.on("create", refresh));
    this.registerEvent(this.app.vault.on("modify", refresh));
    this.registerEvent(this.app.vault.on("delete", refresh));
    this.registerEvent(this.app.vault.on("rename", refresh));
  }

  private async openView(): Promise<void> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
  }
}
