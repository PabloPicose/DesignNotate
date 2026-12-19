import { ButtonComponent, MarkdownRenderChild, SuggestModal, TFile } from "obsidian";
import type { App, Editor } from "obsidian";
import { analyze, orderedQuestions } from "./domain";
import type { Analysis, DecisionNote } from "./domain";
import type { EmbedQuery } from "./document";
import { questionAnchor, questionSections, questionTitle } from "./document";
import { errorMessage } from "./metadata";
import { showAnswerStatus } from "./impact";
import { markRequired, QuestionnaireForm } from "./questionnaire";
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
      // Generated sections already have the question as an anchored title.
      // Keep the full label for standalone forms and edited or missing titles.
      let hasTitle = false;
      const single = selected.length === 1 && "id" in query ? selected[0] : undefined;
      if (single && state.readDocument) {
        const file = this.app.vault.getAbstractFileByPath(this.sourcePath);
        if (file instanceof TFile) {
          const block = this.app.metadataCache.getFileCache(file)?.blocks?.[questionAnchor(single.decision.id)];
          if (block) {
            const source = await state.readDocument(file);
            if (this.closed || generation !== this.generation) return;
            hasTitle = source.slice(block.position.start.offset, block.position.end.offset).trim() === questionTitle(single.decision);
          }
        }
      }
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
        const evaluation = analysis.evaluations.get(note.path);
        if (!evaluation) throw new Error(`No se pudo evaluar ${note.path}.`);
        row.details.dataset.decisionId = note.decision.id;
        const { answer, question } = note.decision;
        const summary = row.title.parentElement;
        if (hasTitle) {
          const value = typeof answer === "boolean" ? (answer ? "Sí" : "No") : answer;
          row.title.setText(value ?? (evaluation.situation === "available" ? "Responder" : "Ver detalles"));
          summary?.setAttribute("aria-label", `${question} — ${row.title.textContent}`);
        } else {
          row.title.setText(question);
          summary?.removeAttribute("aria-label");
        }
        if (note.decision.required && answer === null && evaluation.situation === "available") {
          markRequired(row.title);
        }
        showAnswerStatus(row.state, note.decision, evaluation.situation, analysis);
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
  app: App, repository: DecisionRepository, editor: Pick<Editor, "lastLine" | "getLine" | "replaceRange" | "getValue">,
): Promise<void> {
  const state = await repository.load();
  if (state.errors.length) throw new Error("Corrige las notas inválidas antes de insertar preguntas.");
  const topics = [...new Set(state.notes.map(note => note.decision.topic))].sort();
  if (!topics.length) throw new Error("No hay temas con preguntas para insertar.");
  new TopicSelector(app, topics, topic => {
    const sections = questionSections(state.notes, topic);
    const panel = /^(?:`{3,}|~{3,})designnotate[ \t]*\r?\n\s*pending:\s*true\s*$/m.test(editor.getValue())
      ? "" : "\n\n```designnotate\npending: true\n```";
    const line = editor.lastLine();
    editor.replaceRange(`\n\n## Preguntas · ${topic}${panel}\n\n${sections}\n`, { line, ch: editor.getLine(line).length });
  }).open();
}
