import { analyze, availableOptions, dependencyIds } from "./domain";
import type { DecisionNote, Diagnostic } from "./domain";

export interface ContextQuery {
  topic?: string;
  tags?: string[];
  ids?: string[];
  ref?: string;
}
export interface SourceError {
  path: string;
  message: string;
}

const resolutions: Record<Diagnostic["code"], string[]> = {
  "duplicate-id": ["Identifica las notas duplicadas.", "Propón IDs únicos y actualiza las referencias a la identidad correcta."],
  "missing-dependency": ["Busca la decisión por tema y etiquetas.", "Propón corregir la referencia o crear la decisión ausente; no inventes una respuesta."],
  "condition-type": ["Comprueba el tipo y las opciones de la dependencia.", "Propón una condición compatible con esos valores."],
  "dependency-cycle": ["Revisa las aristas indicadas.", "Propón separar o eliminar una dependencia para romper el ciclo."],
};

export function contextReport(
  notes: readonly DecisionNote[], sourceErrors: readonly SourceError[] = [], query: ContextQuery = {},
  vaultTags: readonly string[] = [],
) {
  const analysis = analyze(notes);
  const refMatches = query.ref
    ? notes.filter(note => (note.references ?? []).some(reference =>
      reference.kind === "requirement"
        ? reference.id === query.ref
        : reference.kind === "note"
          ? reference.path === query.ref || reference.heading === query.ref
          : `${reference.root}/${reference.path}` === query.ref ||
            reference.symbol === query.ref))
    : [];
  const matches = notes.filter(note =>
    (!query.topic || note.decision.topic.toLocaleLowerCase() === query.topic.toLocaleLowerCase()) &&
    (!query.ids || query.ids.includes(note.decision.id)) &&
    (!query.ref || refMatches.includes(note)) &&
    (query.tags ?? []).every(tag => (note.tags ?? []).some(value => {
      const normalized = value.toLocaleLowerCase();
      const target = tag.replace(/^#/, "").toLocaleLowerCase();
      return normalized === target || normalized.startsWith(`${target}/`);
    })));
  const selected = new Set(matches.map(note => note.path));
  const dependencies = new Set<string>();
  const dependents = new Set<string>();
  const expandDependencies = (note: DecisionNote) => {
    for (const id of dependencyIds(note.decision)) {
      // Keep all candidates when an ID is duplicated, rather than hiding ambiguity.
      for (const parent of notes.filter(item => item.decision.id === id)) {
        if (dependencies.has(parent.path)) continue;
        dependencies.add(parent.path);
        expandDependencies(parent);
      }
    }
  };
  const expandDependents = (note: DecisionNote) => {
    for (const child of notes.filter(item => dependencyIds(item.decision).includes(note.decision.id))) {
      if (dependents.has(child.path)) continue;
      dependents.add(child.path);
      expandDependencies(child);
      expandDependents(child);
    }
  };
  for (const note of matches) {
    expandDependencies(note);
    expandDependents(note);
  }

  const topics = [...new Set(notes.map(note => note.decision.topic))].sort().map(topic => ({
    topic,
    count: notes.filter(note => note.decision.topic === topic).length,
    tags: [...new Set(notes.filter(note => note.decision.topic === topic).flatMap(note => note.tags ?? []))].sort(),
  }));
  const tagIndex = [...new Set(notes.flatMap(note => note.tags ?? []))].sort().map(tag => ({
    tag,
    topics: [...new Set(notes.filter(note => note.tags?.includes(tag)).map(note => note.decision.topic))].sort(),
    decisions: notes.filter(note => note.tags?.includes(tag)).map(note => note.decision.id).sort(),
  }));
  const decisions = notes.filter(note =>
    selected.has(note.path) || dependencies.has(note.path) || dependents.has(note.path) ||
    analysis.evaluations.get(note.path)?.situation === "invalid").map(note => {
    const evaluation = analysis.evaluations.get(note.path);
    if (!evaluation) throw new Error(`No se pudo evaluar ${note.path}.`);
    const decision = note.decision;
    return {
      path: note.path, schema: decision.schema, id: decision.id, topic: decision.topic, tags: note.tags ?? [],
      references: note.references ?? [],
      reference_statuses: note.referenceStatuses ?? [],
      selected: selected.has(note.path),
      roles: [
        ...(selected.has(note.path) ? ["selected"] : []),
        ...(dependencies.has(note.path) ? ["dependency"] : []),
        ...(dependents.has(note.path) ? ["dependent"] : []),
        ...(evaluation.situation === "invalid" ? ["diagnostic"] : []),
      ],
      question: decision.question, type: decision.type, required: decision.required,
      answer: decision.answer, status: decision.status, revision: decision.revision, reason: decision.reason,
      usable: decision.status === "accepted" && evaluation.situation === "available",
      situation: evaluation.situation, messages: evaluation.messages,
      options: availableOptions(decision, notes), base_options: decision.options, options_when: decision.options_when,
      applicable_when: decision.applicable_when, reviewed_dependencies: decision.reviewed_dependencies,
      review_when_changed: decision.review_when_changed,
      reviewed_review_dependencies: decision.reviewed_review_dependencies,
      history_length: decision.history.length,
      dependencies: dependencyIds(decision).map(id => {
        const candidates = notes.filter(item => item.decision.id === id);
        return {
          id,
          reviewed_revision: decision.reviewed_dependencies[id] ?? null,
          candidates: candidates.map(parent => ({
            path: parent.path, topic: parent.decision.topic, tags: parent.tags ?? [],
            revision: parent.decision.revision, answer: parent.decision.answer, status: parent.decision.status,
            situation: analysis.evaluations.get(parent.path)?.situation,
          })),
        };
      }),
      dependents: notes.filter(item => dependencyIds(item.decision).includes(decision.id))
        .map(child => ({ id: child.decision.id, topic: child.decision.topic, path: child.path })),
    };
  });
  const conflicts = notes.flatMap(note => {
    const evaluation = analysis.evaluations.get(note.path);
    if (!evaluation) throw new Error(`No se pudo evaluar ${note.path}.`);
    const identity = {
      path: note.path, id: note.decision.id, topic: note.decision.topic, tags: note.tags ?? [],
      approval_required: note.decision.status === "accepted",
    };
    const diagnostics = analysis.diagnostics.get(note.path) ?? [];
    if (diagnostics.length) {
      return diagnostics.map(issue => ({
        ...identity, code: issue.code, severity: "error", messages: [issue.message],
        related_ids: issue.relatedIds,
        resolution: [...resolutions[issue.code], "Conserva el historial y solicita autorización antes de modificar decisiones aceptadas."],
      }));
    }
    if (evaluation.situation === "needs-review") {
      const inactive = note.decision.type === "select" && typeof note.decision.answer === "string" &&
        !availableOptions(note.decision, notes).includes(note.decision.answer);
      return [{
        ...identity, code: inactive ? "inactive-answer" : "stale-dependency", severity: "warning",
        messages: evaluation.messages, related_ids: dependencyIds(note.decision),
        resolution: [
          "Lee las dependencias y sus revisiones actuales, aunque pertenezcan a otros temas.",
          inactive ? "Propón una respuesta entre las opciones activas; conserva la anterior." : "Propón confirmar o cambiar la respuesta tras revisar las nuevas restricciones.",
          "Tras autorización, crea una revisión y registra las revisiones de dependencias confirmadas.",
        ],
      }];
    }
    if (evaluation.situation === "blocked") {
      return [{
        ...identity, code: "blocked-dependency", severity: "info", messages: evaluation.messages,
        related_ids: dependencyIds(note.decision),
        resolution: ["Resuelve primero las dependencias indicadas en sus respectivos temas.", "No aceptes esta respuesta mientras siga bloqueada."],
      }];
    }
    return [];
  });
  const errors = sourceErrors.map(error => ({
    ...error, code: "invalid-note", severity: "error", approval_required: true,
    resolution: ["Corrige el YAML o el esquema de la nota.", "No alteres decisiones aceptadas sin autorización."],
  }));
  return {
    format: "designnotate-context-v1",
    ok: errors.length === 0 && !conflicts.some(conflict => conflict.severity === "error"),
    needs_attention: conflicts.some(conflict => conflict.severity === "warning"),
    selection: { topic: query.topic ?? null, tags: query.tags ?? [], matched: matches.map(note => note.path) },
    reference_selection: query.ref ? {
      ref: query.ref,
      direct_matches: refMatches.map(note => ({ id: note.decision.id, path: note.path, topic: note.decision.topic })),
      references: refMatches.flatMap(note => (note.references ?? []).filter(reference =>
        reference.kind === "requirement"
          ? reference.id === query.ref
          : reference.kind === "note"
            ? reference.path === query.ref || reference.heading === query.ref
            : `${reference.root}/${reference.path}` === query.ref || reference.symbol === query.ref)),
    } : null,
    total_decisions: notes.length,
    vault_tag_index: {
      coverage: ["all-vault YAML tags when supplied", "decision YAML tags", "Obsidian explicit/body tags when available"],
      tags: [...new Set([...vaultTags, ...notes.flatMap(note => note.tags ?? [])])].sort(),
    },
    topics, tag_index: tagIndex, decisions, conflicts, errors,
  };
}
