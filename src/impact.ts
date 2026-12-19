import type { Analysis, ChangeImpact, Decision, DecisionNote, Situation } from "./domain";

let helpSequence = 0;
export const situationLabels: Record<Situation, string> = {
  available: "Disponible", blocked: "Bloqueada", "not-applicable": "No aplicable",
  "needs-review": "Necesita revisión", invalid: "Inválida", superseded: "Sustituida",
};

// Review sources gate acceptance but still allow drafting a proposal.
export function pendingReviewSources(decision: Decision, analysis: Analysis): string[] {
  return decision.review_when_changed.flatMap(rule => {
    const source = analysis.byId.get(rule.decision);
    if (!source) return [rule.decision];
    return source.decision.status === "accepted" && analysis.evaluations.get(source.path)?.situation === "available"
      ? [] : [source.decision.question];
  });
}

export function answerStatus(decision: Decision, situation: Situation, analysis: Analysis): string {
  if (situation !== "available") return situationLabels[situation];
  if (decision.answer === null) {
    if (decision.status === "accepted") return "Omitida";
    return pendingReviewSources(decision, analysis).length ? "Solo propuesta" : "Sin responder";
  }
  return decision.status === "accepted" ? "Contestada" : "Borrador";
}

export function showAnswerStatus(badge: HTMLElement, decision: Decision, situation: Situation, analysis: Analysis): void {
  const answered = situation === "available" && decision.status === "accepted" && decision.answer !== null;
  const label = answerStatus(decision, situation, analysis);
  badge.setText(answered ? `✓ ${label}` : label);
  badge.classList.toggle("designnotate-answered", answered);
  badge.classList.toggle("designnotate-warning", situation === "needs-review");
  badge.classList.toggle("designnotate-error", situation === "invalid");
}

export function renderImpacts(
  container: HTMLElement, impacts: readonly ChangeImpact[], notes: readonly DecisionNote[],
): void {
  container.empty();
  if (!impacts.length) return;
  const heading = container.createDiv({ cls: "designnotate-impact-heading" });
  heading.createEl("h4", { text: `Efectos (${impacts.length})` });
  const help = heading.createSpan({ cls: "designnotate-help" });
  const tooltipId = `designnotate-impact-help-${++helpSequence}`;
  help.createEl("button", {
    text: "?", attr: { type: "button", "aria-label": "Cómo se conservan las respuestas", "aria-describedby": tooltipId },
  });
  help.createSpan({
    text: "Guardar no borra respuestas anteriores: las que dejan de aplicar se conservan y las incompatibles necesitan revisión.",
    cls: "designnotate-tooltip", attr: { id: tooltipId, role: "tooltip" },
  });
  const list = container.createDiv({ cls: "designnotate-impact-list", attr: { "aria-label": "Preguntas afectadas" } });
  for (const impact of impacts) {
    const row = list.createEl("details", { cls: "designnotate-impact-row" });
    const summary = row.createEl("summary");
    summary.createSpan({ text: impact.question, cls: "designnotate-row-title" });
    summary.createSpan({
      text: impact.before === impact.after ? situationLabels[impact.after] : `${situationLabels[impact.before]} → ${situationLabels[impact.after]}`,
      cls: "designnotate-badge",
    });
    const body = row.createDiv({ cls: "designnotate-row-body" });
    const topic = notes.find(note => note.path === impact.path)?.decision.topic;
    if (topic) body.createEl("small", { text: topic });
    if (JSON.stringify(impact.previousOptions) !== JSON.stringify(impact.options)) {
      body.createEl("p", { text: `Opciones: ${impact.options.length ? impact.options.join(", ") : "ninguna"}` });
    }
    if (impact.answer !== null) {
      body.createEl("p", { text: `Respuesta anterior: ${String(impact.answer)}` });
      if (impact.answerUnavailable) body.createSpan({ text: "Fuera de las opciones activas", cls: "designnotate-badge" });
    }
  }
}
