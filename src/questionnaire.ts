import { ButtonComponent, Modal } from "obsidian";
import type { App } from "obsidian";
import {
  analyze, availableOptions, changeImpact, orderedQuestions, relevantDecisionNotes, revise,
} from "./domain";
import type { ChangeImpact, Decision, DecisionNote } from "./domain";
import { errorMessage } from "./metadata";
import type { DecisionRepository } from "./repository";
import { pendingReviewSources, renderImpacts, situationLabels } from "./impact";
export { situationLabels } from "./impact";

let formSequence = 0;

export function markRequired(element: HTMLElement): void {
  element.createSpan({
    text: "*", cls: "designnotate-required",
    attr: { "aria-label": "Obligatoria", title: "Obligatoria" },
  });
}

export interface FormHost {
  app: App;
  refresh(): Promise<void>;
}
interface FormSurface {
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  close(): void;
}

interface Draft {
  answer: Decision["answer"];
  reason: string;
  reasonEdited: boolean;
}

export class QuestionnaireForm {
  private readonly choiceGroup = `designnotate-answer-${++formSequence}`;
  private readonly host: FormHost;
  private readonly repository: DecisionRepository;
  private readonly topic: string;
  private readonly drafts = new Map<string, Draft>();
  private notes: DecisionNote[] = [];
  private current: DecisionNote | undefined;
  private readonly initialId: string | undefined;
  private readonly titleEl: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly surface: FormSurface;
  private readonly navigation: boolean;
  private navigationEl: HTMLFieldSetElement | undefined;
  private fieldset: HTMLFieldSetElement | undefined;
  private previewEl: HTMLElement | undefined;
  private confirmationEl: HTMLElement | undefined;
  private errorEl: HTMLElement | undefined;
  private focusTarget: HTMLElement | undefined;
  private busy = false;
  private closed = false;

  constructor(
    host: FormHost, repository: DecisionRepository, topic: string,
    initialId: string | undefined, surface: FormSurface, navigation: boolean,
  ) {
    this.host = host;
    this.repository = repository;
    this.topic = topic;
    this.initialId = initialId;
    this.surface = surface;
    this.titleEl = surface.titleEl;
    this.contentEl = surface.contentEl;
    this.navigation = navigation;
  }

  open(): void {
    this.titleEl.setText("Preguntas de diseño");
    this.contentEl.createEl("p", { text: "Cargando preguntas…" });
    void this.initialize().catch(error => { this.showError(error); });
  }

  dispose(): void { this.closed = true; }

  private async readState(): Promise<DecisionNote[]> {
    const state = await this.repository.load();
    if (state.errors.length) throw new Error("Corrige las notas inválidas antes de responder.");
    return state.notes;
  }

  private async initialize(): Promise<void> {
    this.notes = await this.readState();
    if (this.closed) return;
    this.current = this.initialId
      ? this.notes.find(note => note.decision.id === this.initialId)
      : this.questions().find(note => note.decision.answer !== null);
    if (!this.current) {
      if (this.initialId) throw new Error(`No existe la pregunta ${this.initialId}.`);
      this.contentEl.empty();
      this.contentEl.createEl("p", { text: "No hay preguntas respondidas en este tema. Puedes responderlas desde sus notas o desde un documento." });
      return;
    }
    this.render();
  }

  private questions(): DecisionNote[] {
    return orderedQuestions(this.notes, this.topic);
  }

  private editable(note: DecisionNote): boolean {
    const situation = analyze(this.notes).evaluations.get(note.path)?.situation;
    return situation === "available" || situation === "needs-review";
  }

  private draft(note: DecisionNote): Draft {
    let draft = this.drafts.get(note.path);
    if (!draft) {
      draft = { answer: note.decision.answer, reason: "", reasonEdited: false };
      this.drafts.set(note.path, draft);
    }
    return draft;
  }

  private render(): void {
    if (!this.current || this.closed) return;
    const note = this.current;
    const decision = note.decision;
    const draft = this.draft(note);
    this.contentEl.empty();
    this.contentEl.addClass("designnotate-questionnaire");
    this.titleEl.setText(decision.question);
    const analysis = analyze(this.notes);
    if (decision.required && draft.answer === null && analysis.evaluations.get(note.path)?.situation === "available") {
      markRequired(this.titleEl);
    }
    const questions = this.questions().filter(item => item.decision.answer !== null || item.path === note.path);
    const index = questions.findIndex(item => item.path === note.path);
    if (this.navigation) this.contentEl.createEl("p", {
      text: `${this.topic} · ${index + 1} / ${questions.length}`,
      cls: "designnotate-progress",
    });
    const fieldset = this.contentEl.createEl("fieldset");
    const editable = this.editable(note);
    const waiting = editable ? pendingReviewSources(decision, analysis) : [];
    const canAccept = editable && waiting.length === 0;
    if (waiting.length) {
      fieldset.createEl("p", { cls: "designnotate-warning", text:
        `Puedes guardar una propuesta. Para aceptarla, resuelve primero «${waiting.join("», «")}».` });
    }
    fieldset.disabled = this.busy || !editable;
    this.fieldset = fieldset;
    const evaluation = analysis.evaluations.get(note.path);
    if (!editable && evaluation) {
      this.contentEl.createEl("p", { text: situationLabels[evaluation.situation], cls: "designnotate-warning" });
      const explanation = this.contentEl.createEl("details");
      explanation.createEl("summary", { text: "Ver dependencias" });
      evaluation.messages.forEach(message => explanation.createEl("p", { text: message }));
    }
    fieldset.createDiv({ text: "Respuesta", cls: "designnotate-answer-label" });
    if (decision.type === "text") {
      const input = fieldset.createEl("textarea", { attr: { "aria-label": "Respuesta" } });
      input.required = decision.required;
      input.setAttribute("aria-required", String(decision.required));
      input.value = typeof draft.answer === "string" ? draft.answer : "";
      input.addEventListener("input", () => {
        draft.answer = input.value.trim() === "" ? null : input.value;
        this.updatePreview();
      });
    } else {
      const options: { label: string; value: string | boolean }[] = decision.type === "boolean"
        ? [{ label: "Sí", value: true }, { label: "No", value: false }]
        : availableOptions(decision, this.notes).map(value => ({ label: value, value }));
      const choices = fieldset.createDiv({ cls: "designnotate-choices" });
      for (const option of options) {
        const label = choices.createEl("label", { cls: "designnotate-choice" });
        const radio = label.createEl("input", { type: "radio", attr: { "aria-label": option.label } });
        radio.name = this.choiceGroup;
        radio.required = decision.required;
        radio.setAttribute("aria-required", String(decision.required));
        radio.checked = draft.answer === option.value;
        label.classList.toggle("is-selected", radio.checked);
        label.createSpan({ text: option.label });
        radio.addEventListener("change", () => {
          choices.querySelectorAll(".designnotate-choice.is-selected").forEach(element => {
            element.classList.remove("is-selected");
          });
          label.classList.add("is-selected");
          draft.answer = option.value;
          this.updatePreview();
        });
      }
      if (decision.type === "select" && typeof draft.answer === "string" &&
          !options.some(option => option.value === draft.answer)) {
        fieldset.createEl("p", {
          text: `Respuesta anterior: ${draft.answer}. Elige una opción de la nueva rama.`,
          cls: "designnotate-warning",
        });
      }
    }
    if (!decision.required) {
      new ButtonComponent(fieldset).setButtonText("Dejar sin respuesta").onClick(() => {
        draft.answer = null;
        this.render();
      });
    }
    const details = fieldset.createEl("details", { cls: "designnotate-reason" });
    details.createEl("summary", { text: "Motivo" });
    const reason = details.createEl("textarea", { attr: { "aria-label": "Motivo", placeholder: "Puedes añadir una explicación" } });
    reason.value = draft.reason;
    reason.addEventListener("input", () => {
      draft.reason = reason.value;
      draft.reasonEdited = true;
      this.updatePreview();
    });
    this.errorEl = fieldset.createDiv({ cls: "designnotate-error", attr: { role: "alert" } });
    this.previewEl = fieldset.createDiv({ cls: "designnotate-impact", attr: { "aria-live": "polite" } });
    this.confirmationEl = fieldset.createDiv({ cls: "designnotate-confirmation" });
    const navigation = this.contentEl.createEl("fieldset", { cls: "designnotate-toolbar" });
    navigation.disabled = this.busy;
    this.navigationEl = navigation;
    if (this.navigation) {
      const preceding = questions[index - 1];
      const following = questions[index + 1];
      new ButtonComponent(navigation).setButtonText("Anterior").setDisabled(!preceding).onClick(() => {
        if (preceding) { this.current = preceding; this.render(); }
      });
      new ButtonComponent(navigation).setButtonText("Siguiente").setDisabled(!following).onClick(() => {
        if (following) { this.current = following; this.render(); }
      });
    }
    new ButtonComponent(navigation).setButtonText("Guardar").setCta().setDisabled(!canAccept)
      .onClick(() => { this.run(() => this.prepareSave(false, "accepted")); });
    if (this.navigation) new ButtonComponent(navigation).setButtonText("Guardar y cerrar").setDisabled(!canAccept)
      .onClick(() => { this.run(() => this.prepareSave(true, "accepted")); });
    new ButtonComponent(navigation).setButtonText("Guardar propuesta").setDisabled(!editable)
      .onClick(() => { this.run(() => this.prepareSave(this.navigation, "proposed")); });
    this.updatePreview();
    this.focusTarget = fieldset.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? undefined;
    if (!this.busy) this.focusTarget?.focus();
  }

  private candidate(note: DecisionNote, status: "accepted" | "proposed"): Decision {
    const draft = this.draft(note);
    if (!this.editable(note)) throw new Error("Esta pregunta no está disponible para responder.");
    if (status === "accepted" && note.decision.required && draft.answer === null) {
      throw new Error("Selecciona o escribe una respuesta.");
    }
    if (status === "accepted" && note.decision.status === status &&
        draft.answer === note.decision.answer && (!draft.reasonEdited || draft.reason.trim() === note.decision.reason) &&
        analyze(this.notes).evaluations.get(note.path)?.situation === "available") return note.decision;
    return revise(note.decision, { answer: draft.answer, reason: draft.reason, status }, this.notes);
  }

  private updatePreview(): void {
    this.confirmationEl?.empty();
    this.errorEl?.empty();
    this.previewEl?.empty();
    if (!this.current || !this.previewEl) return;
    if (!this.editable(this.current)) return;
    if (this.current.decision.required && this.draft(this.current).answer === null) return;
    try {
      const waiting = pendingReviewSources(this.current.decision, analyze(this.notes));
      const revised = this.candidate(this.current, waiting.length ? "proposed" : "accepted");
      this.renderImpact(changeImpact(this.current, revised, this.notes));
      if (this.draft(this.current).answer !== this.current.decision.answer) {
        new ButtonComponent(this.previewEl).setButtonText("Deshacer selección").onClick(() => {
          if (this.current) { this.drafts.delete(this.current.path); this.render(); }
        });
      }
    } catch (error) {
      this.previewEl.createEl("p", { text: errorMessage(error), cls: "designnotate-warning" });
    }
  }

  private renderImpact(impacts: ChangeImpact[]): void {
    if (this.previewEl) renderImpacts(this.previewEl, impacts, this.notes);
  }

  private async prepareSave(closeAfter: boolean, status: "accepted" | "proposed"): Promise<void> {
    if (!this.current) return;
    const expected = this.current;
    const notes = await this.readState();
    if (this.closed) return;
    const current = notes.find(note => note.path === expected.path);
    if (!current || JSON.stringify(current.decision) !== JSON.stringify(expected.decision)) {
      throw new Error("La nota cambió. Cierra y vuelve a abrir el recorrido.");
    }
    this.notes = notes;
    this.current = current;
    const revised = this.candidate(current, status);
    const impact = changeImpact(current, revised, notes);
    const baseline = JSON.stringify(relevantDecisionNotes(current, notes));
    this.renderImpact(impact);
    if (impact.length && (current.decision.answer !== null || impact.some(item => item.answer !== null))) {
      this.confirmationEl?.empty();
      this.confirmationEl?.createEl("p", { text: "Confirma los efectos o cancela el cambio." });
      if (this.confirmationEl) {
        const confirm = new ButtonComponent(this.confirmationEl).setButtonText("Confirmar cambio").setCta().onClick(() => {
          this.run(() => this.persist(current, revised, baseline, closeAfter));
        });
        this.focusTarget = confirm.buttonEl;
        new ButtonComponent(this.confirmationEl).setButtonText("Cancelar cambio").onClick(() => {
          this.drafts.delete(current.path);
          this.render();
        });
      }
      return;
    }
    await this.persist(current, revised, baseline, closeAfter);
  }

  private async persist(
    current: DecisionNote, revised: Decision, baseline: string, closeAfter: boolean,
  ): Promise<void> {
    const latest = await this.readState();
    if (this.closed) return;
    if (JSON.stringify(relevantDecisionNotes(current, latest)) !== baseline) {
      throw new Error("El diseño cambió mientras revisabas los efectos. Vuelve a pulsar Guardar.");
    }
    if (revised !== current.decision) await this.repository.save(current, revised);
    this.drafts.delete(current.path);
    await this.host.refresh();
    if (closeAfter) { this.surface.close(); return; }
    this.notes = await this.readState();
    if (this.closed) return;
    this.current = this.notes.find(note => note.path === current.path);
    if (!this.current) throw new Error("La pregunta ya no existe. Vuelve a abrir el documento.");
    this.render();
  }

  private run(operation: () => Promise<void>): void {
    if (this.busy) return;
    this.busy = true;
    if (this.fieldset) this.fieldset.disabled = true;
    if (this.navigationEl) this.navigationEl.disabled = true;
    this.errorEl?.empty();
    void operation().catch(error => { this.showError(error); }).finally(() => {
      this.busy = false;
      if (this.fieldset) this.fieldset.disabled = !this.current || !this.editable(this.current);
      if (this.navigationEl) this.navigationEl.disabled = false;
      this.focusTarget?.focus();
    });
  }

  private showError(error: unknown): void {
    console.error("Designnotate: formulario", error);
    if (!this.errorEl) this.errorEl = this.contentEl.createDiv({ cls: "designnotate-error", attr: { role: "alert" } });
    this.errorEl.setText(errorMessage(error));
  }
}

export class QuestionnaireModal extends Modal {
  private readonly form: QuestionnaireForm;

  constructor(host: FormHost, repository: DecisionRepository, topic: string, initialId?: string) {
    super(host.app);
    this.form = new QuestionnaireForm(host, repository, topic, initialId, {
      titleEl: this.titleEl, contentEl: this.contentEl, close: () => { this.close(); },
    }, true);
  }

  onOpen(): void { this.form.open(); }
  onClose(): void { this.form.dispose(); }
}
