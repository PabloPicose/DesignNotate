import { ButtonComponent, MarkdownRenderChild, SuggestModal, TFile } from "obsidian";
import type { App, Editor } from "obsidian";
import { analyze, orderedQuestions } from "./domain";
import type { Analysis, DecisionNote } from "./domain";
import type { EmbedQuery } from "./document";
import { questionAnchor, questionSections } from "./document";
import { errorMessage } from "./metadata";
import { markRequired, QuestionnaireForm, situationLabels } from "./questionnaire";
import type { DecisionRepository } from "./repository";

function byQuestionId(notes: DecisionNote[], analysis: Analysis, id: string): DecisionNote[] {
  const match = analysis.byId.get(id);
  if (!match) return [];
  // Keep both rows visible when the author needs to resolve a duplicate.
  if (analysis.diagnostics.get(match.path)?.some(issue => issue.code === "duplicate-id")) {
    return notes.filter(note => note.decision.id === id);
  }
  return [match];
}

interface QuestionRow {
  note: DecisionNote;
  details: HTMLDetailsElement;
  title: HTMLElement;
  state: HTMLElement;
  tags: HTMLElement;
  body: HTMLElement;
  form: QuestionnaireForm | undefined;
}

export class DocumentQuestions extends MarkdownRenderChild {
  private readonly app: App;
  private readonly repository: DecisionRepository;
  private readonly sourcePath: string;
  private readonly query: EmbedQuery;
  private readonly rows = new Map<string, QuestionRow>();
  private readonly listEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  private generation = 0;
  private closed = false;

  constructor(container: HTMLElement, app: App, repository: DecisionRepository, sourcePath: string, query: EmbedQuery) {
    super(container);
    this.app = app;
    this.repository = repository;
    this.sourcePath = sourcePath;
    this.query = query;
    container.addClass("designnotate-document");
    if ("topic" in query) container.createEl("h3", { text: `Preguntas · ${query.topic}` });
    this.errorEl = container.createDiv({ cls: "designnotate-error", attr: { role: "alert" } });
    this.listEl = container.createDiv();
  }

  onload(): void {
    void this.refresh();
  }

  onunload(): void {
    this.closed = true;
    this.generation++;
    this.rows.forEach(row => row.form?.dispose());
  }

  async refresh(): Promise<void> {
    const generation = ++this.generation;
    try {
      const state = await this.repository.load("display");
      if (this.closed || generation !== this.generation) return;
      const errors = state.errors.map(error => `${error.path}: ${error.message}`);
      const query = this.query;
      const analysis = state.analysis ?? analyze(state.notes);
      const selected = "topic" in query
        ? orderedQuestions(state.notes, query.topic)
        : byQuestionId(state.notes, analysis, query.id);
      const paths = new Set(selected.map(note => note.path));
      for (const [path, row] of this.rows) {
        if (paths.has(path)) continue;
        row.form?.dispose();
        row.details.remove();
        this.rows.delete(path);
      }
      if (!selected.length) errors.push("No hay preguntas para este bloque. Comprueba el tema o el ID.");
      this.errorEl.setText(errors.join("\n"));
      for (const [index, note] of selected.entries()) {
        let row = this.rows.get(note.path);
        if (!row) {
          const details = this.listEl.createEl("details", { cls: "designnotate-question-row" });
          const summary = details.createEl("summary");
          row = {
            note, details, title: summary.createSpan({ cls: "designnotate-row-title" }),
            state: summary.createSpan({ cls: "designnotate-badge" }),
            tags: details.createEl("p", { cls: "designnotate-tags" }),
            body: details.createDiv(), form: undefined,
          };
          const created = row;
          details.addEventListener("toggle", () => {
            if (!details.open) {
              created.form?.dispose();
              created.form = undefined;
              created.body.empty();
              return;
            }
            if (created.form || this.closed) return;
            const tools = created.body.createDiv({ cls: "designnotate-toolbar" });
            new ButtonComponent(tools).setButtonText("Abrir nota").onClick(() => {
              void this.app.workspace.openLinkText(created.note.path, this.sourcePath).catch(error => { this.showError(error); });
            });
            const copy = new ButtonComponent(tools).setButtonText("Copiar enlace").onClick(() => {
              void navigator.clipboard.writeText(`[[${this.referenceTarget(created.note)}]]`)
                .then(() => { copy.setButtonText("Copiado"); }).catch(error => { this.showError(error); });
            });
            const titleEl = created.body.createEl("h4", { cls: "designnotate-sr-only" });
            const contentEl = created.body.createDiv();
            created.form = new QuestionnaireForm(
              { app: this.app, refresh: () => this.refresh() }, this.repository, created.note.decision.topic, created.note.decision.id,
              { titleEl, contentEl, close: () => { details.open = false; } }, false,
            );
            created.form.open();
          });
          this.rows.set(note.path, row);
        }
        row.note = note;
        if (this.listEl.children.item(index) !== row.details) {
          this.listEl.insertBefore(row.details, this.listEl.children.item(index));
        }
        row.title.setText(note.decision.question);
        if (note.decision.required) markRequired(row.title);
        const evaluation = analysis.evaluations.get(note.path);
        if (!evaluation) throw new Error(`No se pudo evaluar ${note.path}.`);
        row.state.setText(situationLabels[evaluation.situation]);
        row.tags.setText((note.tags ?? []).map(tag => `#${tag}`).join(" "));
      }
    } catch (error) {
      if (!this.closed && generation === this.generation) this.showError(error);
    }
  }

  private referenceTarget(note: DecisionNote): string {
    const source = this.app.vault.getAbstractFileByPath(this.sourcePath);
    const anchor = questionAnchor(note.decision.id);
    if (source instanceof TFile && this.app.metadataCache.getFileCache(source)?.blocks?.[anchor]) {
      return `${this.sourcePath}#^${anchor}`;
    }
    return note.path;
  }

  private showError(error: unknown): void {
    console.error("Designnotate: documento", error);
    this.errorEl.setText(errorMessage(error));
  }
}

class TopicSelector extends SuggestModal<string> {
  private readonly topics: string[];
  private readonly choose: (topic: string) => void;

  constructor(app: App, topics: string[], choose: (topic: string) => void) {
    super(app);
    this.topics = topics;
    this.choose = choose;
    this.setPlaceholder("Selecciona el tema de las preguntas");
  }
  getSuggestions(query: string): string[] {
    return this.topics.filter(topic => topic.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  }
  renderSuggestion(topic: string, element: HTMLElement): void { element.setText(topic); }
  onChooseSuggestion(topic: string): void { this.choose(topic); }
}

export async function insertTopicQuestions(
  app: App, repository: DecisionRepository, editor: Pick<Editor, "lastLine" | "getLine" | "replaceRange">,
): Promise<void> {
  const state = await repository.load();
  if (state.errors.length) throw new Error("Corrige las notas inválidas antes de insertar preguntas.");
  const topics = [...new Set(state.notes.map(note => note.decision.topic))].sort();
  if (!topics.length) throw new Error("No hay temas con preguntas para insertar.");
  new TopicSelector(app, topics, topic => {
    const sections = questionSections(state.notes, topic);
    const line = editor.lastLine();
    editor.replaceRange(`\n\n## Preguntas · ${topic}\n\n${sections}\n`, { line, ch: editor.getLine(line).length });
  }).open();
}
