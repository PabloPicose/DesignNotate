import { MarkdownRenderChild, parseYaml, TFile } from "obsidian";
import type { App, SectionCache } from "obsidian";
import { questionAnchor, questionSchema } from "./document";
import { analyze, orderedQuestions } from "./domain";
import type { Analysis, DecisionNote } from "./domain";
import { pendingReviewSources } from "./impact";
import { errorMessage } from "./metadata";
import type { DecisionRepository } from "./repository";

interface Target {
  note: DecisionNote;
  line: number;
  status: "ready" | "draft" | "blocked";
}

// Reading view and Live Preview mount only part of long documents. Use the
// source sections so off-screen forms also appear, in document order.
export function unanswered(
  source: string, sections: SectionCache[], notes: DecisionNote[], analysis: Analysis,
): Target[] {
  const targets = new Map<string, Target>();
  for (const section of sections) {
    if (section.type !== "code") continue;
    const { start, end } = section.position;
    const code = source.slice(start.offset, end.offset);
    const match = /^\s*(`{3,}|~{3,})designnotate[ \t]*\r?\n([\s\S]*?)\r?\n\s*\1\s*$/.exec(code);
    if (!match) continue;
    // The form itself reports malformed YAML. Other forms remain navigable.
    let parsed;
    try { parsed = questionSchema.safeParse(parseYaml(match[2] ?? "")); }
    catch { continue; }
    if (!parsed.success) continue;
    const query = parsed.data;
    const selected = "id" in query ? [analysis.byId.get(query.id)] : orderedQuestions(notes, query.topic);
    for (const note of selected) {
      if (!note || note.decision.answer !== null || note.decision.status !== "proposed") continue;
      const situation = analysis.evaluations.get(note.path)?.situation;
      if (situation !== "available" && situation !== "blocked") continue;
      if (!targets.has(note.path)) {
        const status = situation === "blocked" ? "blocked" :
          pendingReviewSources(note.decision, analysis).length ? "draft" : "ready";
        targets.set(note.path, { note, line: start.line, status });
      }
    }
  }
  return [...targets.values()];
}

export class PendingQuestions extends MarkdownRenderChild {
  private readonly app: App;
  private readonly repository: DecisionRepository;
  private readonly sourcePath: string;
  private readonly panel: HTMLDetailsElement;
  private readonly summary: HTMLElement;
  private readonly list: HTMLElement;
  private generation = 0;
  private stopJump?: () => void;

  constructor(container: HTMLElement, app: App, repository: DecisionRepository, sourcePath: string) {
    super(container);
    this.app = app;
    this.repository = repository;
    this.sourcePath = sourcePath;
    this.panel = container.createEl("details", { cls: "designnotate-pending" });
    this.panel.open = true;
    this.summary = this.panel.createEl("summary");
    this.list = this.panel.createDiv({ cls: "designnotate-pending-list" });
  }

  onload(): void { void this.refresh(); }
  onunload(): void { this.generation++; this.stopJump?.(); }

  async refresh(): Promise<void> {
    const generation = ++this.generation;
    try {
      const file = this.app.vault.getAbstractFileByPath(this.sourcePath);
      if (!(file instanceof TFile)) throw new Error("No se encuentra el documento.");
      const state = await this.repository.load("display");
      const source = await (state.readDocument?.(file) ?? this.app.vault.cachedRead(file));
      if (generation !== this.generation) return;
      const metadata = this.app.metadataCache.getFileCache(file);
      if (!metadata?.sections) throw new Error("Obsidian está indexando el documento.");
      const targets = unanswered(source, metadata.sections, state.notes, state.analysis ?? analyze(state.notes));
      const blocked = targets.filter(target => target.status === "blocked").length;
      const drafts = targets.filter(target => target.status === "draft").length;
      const counts = [`${targets.length} sin responder`];
      if (drafts) counts.push(`${drafts} solo propuesta`);
      if (blocked) counts.push(`${blocked} ${blocked === 1 ? "bloqueada" : "bloqueadas"}`);
      this.summary.setText(targets.length ? counts.join(" · ") :
        state.errors.length ? "No se pudo completar la lista" : "Sin preguntas pendientes");
      const scroll = this.list.scrollTop;
      this.list.empty();
      if (state.errors.length) this.list.createEl("p", { cls: "designnotate-error", text: "Hay notas con errores. La lista puede estar incompleta." });
      const order = { ready: 0, draft: 1, blocked: 2 };
      for (const target of targets.sort((a, b) => order[a.status] - order[b.status])) {
        const { id, question } = target.note.decision;
        const anchor = questionAnchor(id);
        const link = metadata.blocks?.[anchor] ? `${this.sourcePath}#^${anchor}` : this.sourcePath;
        const item = this.list.createEl("a", { text: question, attr: { href: link } });
        if (target.status !== "ready") {
          item.createSpan({ text: target.status === "blocked" ? "Bloqueada" : "Solo propuesta", cls: "designnotate-badge" });
        }
        item.addEventListener("click", event => {
          event.preventDefault();
          void this.jump(target, link).catch(error => this.showError(error));
        });
      }
      this.list.scrollTop = scroll;
    } catch (error) {
      if (generation === this.generation) this.showError(error);
    }
  }

  private showError(error: unknown): void {
    this.summary.setText("Preguntas pendientes");
    this.list.empty();
    this.list.createEl("p", { cls: "designnotate-error", text: errorMessage(error) });
  }

  private async jump(target: Target, link: string): Promise<void> {
    this.stopJump?.();
    const pane = this.panel.closest(".markdown-source-view, .markdown-preview-view, .workspace-leaf-content")
      ?? this.containerEl.parentElement;
    const reveal = () => {
      const row = Array.from(pane?.querySelectorAll<HTMLDetailsElement>("details[data-decision-id]") ?? [])
        .find(item => item.dataset.decisionId === target.note.decision.id);
      if (!row) return false;
      row.open = true;
      row.querySelector("summary")?.focus({ preventScroll: true });
      row.scrollIntoView({ block: "center" });
      // Live Preview can reposition the editor after the native link jump and
      // the form expands asynchronously. Correct only an off-screen summary.
      window.setTimeout(() => {
        if (!row.isConnected || !row.open || !pane) return;
        const bounds = pane.getBoundingClientRect();
        const top = row.getBoundingClientRect().top;
        if (top < bounds.top || top >= bounds.bottom - 40) row.scrollIntoView({ block: "center" });
      }, 350);
      return true;
    };
    if (reveal()) return;
    if (pane) {
      const observer = new MutationObserver(() => { if (reveal()) stop(); });
      const stop = () => { observer.disconnect(); window.clearTimeout(timer); };
      const timer = window.setTimeout(stop, 2500);
      this.stopJump = stop;
      observer.observe(pane, { childList: true, subtree: true });
    }
    await this.app.workspace.openLinkText(link, this.sourcePath, false,
      link === this.sourcePath ? { eState: { line: target.line } } : undefined);
  }
}
