import { ButtonComponent, ItemView, Modal, Notice, Setting, WorkspaceLeaf } from "obsidian";
import { analyze, conditionsSchema, createDecision, optionsRulesSchema } from "./domain";
import type { Decision } from "./domain";
import { markRequired, QuestionnaireModal, situationLabels } from "./questionnaire";
import { answerStatus, showAnswerStatus } from "./impact";
import { errorMessage } from "./repository";
import type { DecisionRepository, VaultState } from "./repository";
import { tagsSchema } from "./metadata";

export const VIEW_TYPE = "designnotate-decisions";
const statusLabels: Record<Decision["status"], string> = {
  proposed: "Propuesta",
  accepted: "Aceptada",
  superseded: "Sustituida",
};

export function report(error: unknown): void {
  console.error("Designnotate", error);
  new Notice(`Designnotate: ${errorMessage(error)}`, 10000);
}

export class DecisionView extends ItemView {
  private readonly repository: DecisionRepository;
  private generation = 0;
  private filter = "";
  private topic = "";
  private currentOnly = false;

  constructor(leaf: WorkspaceLeaf, repository: DecisionRepository) {
    super(leaf);
    this.repository = repository;
  }

  getViewType(): string { return VIEW_TYPE; }
  getDisplayText(): string { return "Designnotate"; }
  getIcon(): string { return "list-tree"; }

  async onOpen(): Promise<void> { await this.refresh(); }
  async onClose(): Promise<void> { this.generation++; }

  async refresh(mode?: "display"): Promise<void> {
    const generation = ++this.generation;
    try {
      const state = await this.repository.load(mode);
      if (generation !== this.generation) return;
      this.render(state);
    } catch (error) {
      if (generation !== this.generation) return;
      console.error("Designnotate", error);
      this.contentEl.empty();
      this.contentEl.createEl("p", { text: errorMessage(error), cls: "designnotate-error" });
      new ButtonComponent(this.contentEl).setButtonText("Actualizar").onClick(() => { void this.refresh(); });
    }
  }

  private render(state: VaultState): void {
    this.contentEl.empty();
    this.contentEl.addClass("designnotate");
    this.contentEl.createEl("h2", { text: "Decisiones de diseño" });
    const toolbar = this.contentEl.createDiv({ cls: "designnotate-toolbar" });
    new ButtonComponent(toolbar).setButtonText("Nueva decisión").onClick(() => {
      new CreateDecisionModal(this, this.repository).open();
    });
    new ButtonComponent(toolbar).setButtonText("Actualizar").onClick(() => { void this.refresh(); });
    new ButtonComponent(toolbar).setButtonText(this.currentOnly ? "Mostrar todas" : "Solo vigentes").onClick(() => {
      this.currentOnly = !this.currentOnly;
      void this.refresh();
    });
    const topics = [...new Set(state.notes.map(note => note.decision.topic))].sort();
    if (!topics.includes(this.topic)) this.topic = topics[0] ?? "";
    if (topics.length) {
      new Setting(this.contentEl).setName("Tema").addDropdown(input => {
        topics.forEach(topic => { input.addOption(topic, topic); });
        input.setValue(this.topic).onChange(value => { this.topic = value; renderList(); });
      });
      new ButtonComponent(toolbar).setButtonText("Recorrer preguntas").setCta().onClick(() => {
        new QuestionnaireModal(this, this.repository, this.topic).open();
      });
    }
    const input = this.contentEl.createEl("input", {
      type: "search", placeholder: "Buscar tema, etiqueta, ID o pregunta…",
      attr: { "aria-label": "Buscar decisiones" },
    });
    input.value = this.filter;
    const errors = this.contentEl.createDiv({ cls: "designnotate-errors" });
    for (const error of state.errors) {
      errors.createEl("p", { text: `${error.path}: ${error.message}`, cls: "designnotate-error" });
    }
    const list = this.contentEl.createDiv();
    const analysis = state.analysis ?? analyze(state.notes);
    const renderList = () => {
      list.empty();
      const selected = state.notes.filter(note =>
        note.decision.topic === this.topic &&
        `${note.decision.topic} ${(note.tags ?? []).map(tag => `#${tag}`).join(" ")} ${note.decision.id} ${note.decision.question}`.toLocaleLowerCase()
          .includes(this.filter.toLocaleLowerCase()) &&
        (!this.currentOnly || (note.decision.status === "accepted" &&
          analysis.evaluations.get(note.path)?.situation === "available")));
      if (!selected.length) list.createEl("p", { text: "No hay decisiones que mostrar." });
      for (const note of selected) {
        const evaluation = analysis.evaluations.get(note.path);
        if (!evaluation) continue;
        const card = list.createEl("details", { cls: "designnotate-question-row" });
        const summary = card.createEl("summary");
        summary.createSpan({ text: note.decision.question, cls: "designnotate-row-title" });
        showAnswerStatus(summary.createSpan({ cls: "designnotate-badge" }), note.decision, evaluation.situation, analysis);
        card.createEl("p", { text: `${note.decision.topic} · ${note.decision.id} · r${note.decision.revision}` });
        if (note.tags?.length) card.createEl("p", { text: note.tags.map(tag => `#${tag}`).join(" "), cls: "designnotate-tags" });
        if (note.references?.length) {
          card.createEl("p", {
            text: `Referencias: ${note.references.map(reference =>
              reference.kind === "requirement" ? `requisito ${reference.id}` :
                reference.kind === "note"
                  ? `nota ${reference.path}${reference.heading ? `#${reference.heading}` : ""}`
                  : `${reference.kind} ${reference.root}/${reference.path}${reference.symbol ? `#${reference.symbol}` : ""}`).join(", ")}`,
          });
        }
        card.createEl("p", {
          text: `${answerStatus(note.decision, evaluation.situation, analysis)} · ${statusLabels[note.decision.status]}`,
          cls: evaluation.situation === "invalid" ? "designnotate-error" : "designnotate-status",
        });
        card.createEl("p", { text: `Respuesta conservada: ${note.decision.answer === null ? "Sin respuesta" :
          typeof note.decision.answer === "boolean" ? (note.decision.answer ? "Sí" : "No") : note.decision.answer}` });
        for (const message of evaluation.messages) card.createEl("p", { text: message });
        const actions = card.createDiv({ cls: "designnotate-toolbar" });
        new ButtonComponent(actions).setButtonText("Abrir nota").onClick(() => {
          void this.app.workspace.openLinkText(note.path, "").catch(report);
        });
        new ButtonComponent(actions).setButtonText("Formulario")
          .setDisabled(note.decision.answer === null && !["available", "needs-review"].includes(evaluation.situation))
          .onClick(() => { new QuestionnaireModal(this, this.repository, note.decision.topic, note.decision.id).open(); });
        const copyReport = new ButtonComponent(actions).setButtonText("Copiar informe IA");
        copyReport.onClick(() => {
          const brief = [
            `${note.decision.id} r${note.decision.revision}`,
            `situación=${evaluation.situation}`,
            `status=${note.decision.status}`,
            `usable=${note.decision.status === "accepted" && evaluation.situation === "available"}`,
            `respuesta=${JSON.stringify(note.decision.answer)}`,
            `ruta=${note.path}`,
            ...evaluation.messages.map(message => `causa=${message}`),
            ...(note.references ?? []).map(reference => `referencia=${JSON.stringify(reference)}`),
          ].join("\n");
          void navigator.clipboard.writeText(brief).catch(error => report(error));
        });
        if (note.decision.history.length) {
          const details = card.createEl("details");
          details.createEl("summary", { text: "Historial" });
          details.createEl("pre", { text: JSON.stringify(note.decision.history, null, 2) });
        }
      }
    };
    input.addEventListener("input", () => { this.filter = input.value; renderList(); });
    renderList();
  }
}

class CreateDecisionModal extends Modal {
  private readonly view: DecisionView;
  private readonly repository: DecisionRepository;

  constructor(view: DecisionView, repository: DecisionRepository) {
    super(view.app);
    this.view = view;
    this.repository = repository;
  }

  onOpen(): void {
    this.titleEl.setText("Nueva decisión");
    let id = "", topic = "", question = "", reason = "", options = "", dependencies = "[]", tags = "";
    let type: Decision["type"] = "boolean";
    const idSetting = new Setting(this.contentEl).setName("ID estable").addText(input => input.onChange(value => { id = value; }));
    markRequired(idSetting.nameEl);
    const topicSetting = new Setting(this.contentEl).setName("Tema").addText(input => input.onChange(value => { topic = value; }));
    markRequired(topicSetting.nameEl);
    const tagOptions = this.contentEl.createEl("datalist", { attr: { id: "designnotate-tag-options" } });
    const metadataCache = this.view.app.metadataCache as unknown as { getTags?: () => Record<string, number> };
    for (const tag of Object.keys(metadataCache?.getTags?.() ?? {}).sort()) {
      tagOptions.createEl("option", { attr: { value: tag.replace(/^#/, "") } });
    }
    new Setting(this.contentEl).setName("Etiquetas").setDesc("Separadas por espacios o comas; admite etiquetas jerárquicas.")
      .addText(input => {
        input.inputEl.setAttribute("list", "designnotate-tag-options");
        input.onChange(value => { tags = value; });
      });
    const questionSetting = new Setting(this.contentEl).setName("Pregunta").addText(input => input.onChange(value => { question = value; }));
    markRequired(questionSetting.nameEl);
    new Setting(this.contentEl).setName("Tipo").addDropdown(input => input
      .addOptions({ boolean: "Sí / No", text: "Texto", select: "Selección" })
      .onChange(value => {
        if (value === "boolean" || value === "text" || value === "select") type = value;
      }));
    new Setting(this.contentEl).setName("Opciones").setDesc("Para selección: una opción por línea.")
      .addTextArea(input => input.onChange(value => { options = value; }));
    let required = true, optionRules = "[]";
    new Setting(this.contentEl).setName("Respuesta obligatoria").addToggle(input =>
      input.setValue(required).onChange(value => { required = value; }));
    new Setting(this.contentEl).setName("Opciones condicionales")
      .setDesc('JSON: [{"when":[{"decision":"modelos.uso","equals":true}],"options":["Local","Remoto"]}]')
      .addTextArea(input => input.setValue(optionRules).onChange(value => { optionRules = value; }));
    new Setting(this.contentEl).setName("Condiciones")
      .setDesc('JSON: [{"decision":"multijugador.activo","equals":true}]. Todas deben cumplirse.')
      .addTextArea(input => input.setValue(dependencies).onChange(value => { dependencies = value; }));
    const details = this.contentEl.createEl("details");
    details.createEl("summary", { text: "Motivo" });
    new Setting(details).addTextArea(input => input.onChange(value => { reason = value; }));
    const errorEl = this.contentEl.createDiv({ cls: "designnotate-error", attr: { role: "alert" } });
    new Setting(this.contentEl).addButton(button => button.setButtonText("Crear propuesta").setCta().onClick(() => {
      button.setDisabled(true);
      errorEl.empty();
      void this.create(id, topic, question, type, options, dependencies, reason, required, optionRules, tags)
        .catch(error => {
          console.error("Designnotate: formulario", error);
          errorEl.setText(errorMessage(error));
        }).finally(() => { button.setDisabled(false); });
    }));
  }

  private async create(
    id: string, topic: string, question: string, type: Decision["type"],
    options: string, dependencies: string, reason: string, required: boolean, optionRules: string, tags: string,
  ): Promise<void> {
    const decision = createDecision(id, topic, question, type,
      options.split("\n").map(value => value.trim()).filter(Boolean),
      conditionsSchema.parse(JSON.parse(dependencies)), reason,
      optionsRulesSchema.parse(JSON.parse(optionRules)), required);
    await this.repository.create(decision, tagsSchema.parse(tags));
    this.close();
    await this.view.refresh();
  }
}
