import { z } from "zod";

const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const nonBlankText = z.string().refine(value => value.trim().length > 0, "El texto no puede estar vacío.");
const answerSchema = z.union([z.boolean(), nonBlankText, z.null()]);
const conditionSchema = z.strictObject({
  decision: identifier,
  equals: z.union([z.boolean(), nonBlankText]),
});
const optionsRuleSchema = z.strictObject({
  when: z.array(conditionSchema).min(1),
  options: z.array(nonBlankText).min(1),
}).superRefine((rule, ctx) => {
  if (new Set(rule.options).size !== rule.options.length ||
      new Set(rule.when.map(condition => condition.decision)).size !== rule.when.length) {
    ctx.addIssue({ code: "custom", message: "No repitas opciones ni dependencias dentro de una regla." });
  }
});
export const conditionsSchema = z.array(conditionSchema);
export const optionsRulesSchema = z.array(optionsRuleSchema);
export const reviewWhenChangedSchema = z.strictObject({
  decision: identifier,
  reason: z.string().trim().min(1),
});
export const reviewWhenChangedListSchema = z.array(reviewWhenChangedSchema);
export const referenceSchema = z.union([
  z.strictObject({ kind: z.literal("note"), path: z.string().trim().min(1), heading: z.string().trim().min(1).optional() }),
  z.strictObject({ kind: z.enum(["code", "test"]), root: z.string().trim().min(1), path: z.string().trim().min(1), symbol: z.string().trim().min(1).optional() }),
  z.strictObject({ kind: z.literal("requirement"), id: z.string().trim().min(1) }),
]);
export const referencesSchema = z.array(referenceSchema);

const snapshotSchema = z.strictObject({
  revision: z.number().int().positive(),
  question: z.string().trim().min(1),
  type: z.enum(["boolean", "text", "select"]),
  answer: answerSchema,
  status: z.enum(["proposed", "accepted", "superseded"]),
  options: z.array(nonBlankText),
  options_when: z.array(optionsRuleSchema).default([]),
  required: z.boolean().default(true),
  applicable_when: z.array(conditionSchema),
  review_when_changed: z.array(reviewWhenChangedSchema).default([]),
  reviewed_dependencies: z.record(identifier, z.number().int().positive()),
  reviewed_review_dependencies: z.record(identifier, z.number().int().positive()).default({}),
  reason: z.string().trim().default(""),
}).superRefine((value, ctx) => {
  if (value.type === "select" &&
      ((value.options.length === 0 && value.options_when.length === 0) ||
       new Set(value.options).size !== value.options.length)) {
    ctx.addIssue({ code: "custom", message: "Una selección necesita opciones únicas.", path: ["options"] });
  }
  if (value.type !== "select" && (value.options.length !== 0 || value.options_when.length !== 0)) {
    ctx.addIssue({ code: "custom", message: "Solo las decisiones de selección pueden tener opciones.", path: ["options"] });
  }
  if (value.answer !== null &&
      (value.type === "boolean" ? typeof value.answer !== "boolean" :
        typeof value.answer !== "string" ||
        (value.type === "select" && !allOptions(value).includes(value.answer)))) {
    ctx.addIssue({ code: "custom", message: "La respuesta no corresponde al tipo o a las opciones.", path: ["answer"] });
  }
  if (value.status === "accepted" && value.required && value.answer === null) {
    ctx.addIssue({ code: "custom", message: "Una decisión aceptada necesita respuesta.", path: ["answer"] });
  }
  const dependencies = value.applicable_when.map(condition => condition.decision);
  if (new Set(dependencies).size !== dependencies.length) {
    ctx.addIssue({ code: "custom", message: "No repitas una dependencia.", path: ["applicable_when"] });
  }
  const reviewDependencies = value.review_when_changed.map(review => review.decision);
  if (new Set(reviewDependencies).size !== reviewDependencies.length) {
    ctx.addIssue({ code: "custom", message: "No repitas una relación de revisión.", path: ["review_when_changed"] });
  }
});

const canonicalDecisionSchema = z.strictObject({
  schema: z.literal(1),
  id: identifier,
  topic: z.string().trim().min(1),
  ...snapshotSchema.shape,
  history: z.array(snapshotSchema),
}).superRefine((value, ctx) => {
  const result = snapshotSchema.safeParse(snapshotOf(value));
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
    }
  }
  if (value.revision !== value.history.length + 1 ||
      value.history.some((snapshot, index) => snapshot.revision !== index + 1)) {
    ctx.addIssue({ code: "custom", message: "El historial debe contener todas las revisiones anteriores en orden.", path: ["history"] });
  }
});
export const decisionSchema = z.preprocess(value => {
  if (typeof value === "object" && value !== null && !Array.isArray(value) &&
      "project" in value && !("topic" in value)) {
    const { project, ...rest } = value;
    return { ...rest, topic: project };
  }
  return value;
}, canonicalDecisionSchema);

export type Snapshot = z.infer<typeof snapshotSchema>;
export type Decision = z.infer<typeof decisionSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type OptionsRule = z.infer<typeof optionsRuleSchema>;
export type Situation = "available" | "blocked" | "not-applicable" | "needs-review" | "invalid" | "superseded";
export interface DecisionNote {
  path: string;
  decision: Decision;
  tags?: string[];
  references?: Reference[];
  referenceStatuses?: ReferenceStatus[];
}
export type Reference = z.infer<typeof referenceSchema>;
export interface ReferenceStatus {
  kind: "note" | "code" | "test" | "requirement";
  reference: Reference;
  status: "found" | "missing" | "ambiguous" | "file-only" | "symbol-unverified" | "requirement-unverified" | "root-unverified";
  location?: string;
  message: string;
}
export interface Evaluation {
  situation: Situation;
  messages: string[];
}
export interface Analysis {
  evaluations: Map<string, Evaluation>;
  byId: Map<string, DecisionNote>;
  diagnostics: Map<string, Diagnostic[]>;
}
export interface Diagnostic {
  code: "duplicate-id" | "missing-dependency" | "condition-type" | "dependency-cycle";
  message: string;
  relatedIds: string[];
}

export function snapshotOf(decision: Snapshot): Snapshot {
  return {
    revision: decision.revision,
    question: decision.question,
    type: decision.type,
    answer: decision.answer,
    status: decision.status,
    options: [...decision.options],
    options_when: decision.options_when.map(rule => ({
      when: rule.when.map(condition => ({ ...condition })),
      options: [...rule.options],
    })),
    required: decision.required,
    applicable_when: decision.applicable_when.map(condition => ({ ...condition })),
    review_when_changed: decision.review_when_changed.map(review => ({ ...review })),
    reviewed_dependencies: { ...decision.reviewed_dependencies },
    reviewed_review_dependencies: { ...decision.reviewed_review_dependencies },
    reason: decision.reason,
  };
}

export function allOptions(decision: Pick<Snapshot, "options" | "options_when">): string[] {
  return [...new Set([...decision.options, ...decision.options_when.flatMap(rule => rule.options)])];
}

export function dependencyConditions(decision: Decision): Condition[] {
  return [...decision.applicable_when, ...decision.options_when.flatMap(rule => rule.when)];
}

export function dependencyIds(decision: Decision): string[] {
  return [...new Set([
    ...dependencyConditions(decision).map(condition => condition.decision),
    ...decision.review_when_changed.map(review => review.decision),
  ])];
}

export function availableOptions(decision: Decision, notes: readonly DecisionNote[]): string[] {
  const byId = new Map(notes.map(note => [note.decision.id, note.decision]));
  const options = decision.options_when.filter(rule => rule.when.every(condition => {
    const parent = byId.get(condition.decision);
    return parent?.status === "accepted" && parent.answer === condition.equals;
  })).flatMap(rule => rule.options);
  return [...new Set([...decision.options, ...options])];
}

export function analyze(notes: readonly DecisionNote[]): Analysis {
  const byId = new Map<string, DecisionNote>();
  const diagnostics = new Map<string, Diagnostic[]>();
  const addError = (path: string, code: Diagnostic["code"], message: string, relatedIds: string[]) => {
    diagnostics.set(path, [...(diagnostics.get(path) ?? []), { code, message, relatedIds }]);
  };

  for (const note of notes) {
    const previous = byId.get(note.decision.id);
    if (previous) {
      addError(previous.path, "duplicate-id", `ID duplicado: ${note.decision.id}`, [note.decision.id]);
      addError(note.path, "duplicate-id", `ID duplicado: ${note.decision.id}`, [note.decision.id]);
    } else byId.set(note.decision.id, note);
  }
  for (const note of notes) {
    for (const condition of dependencyConditions(note.decision)) {
      const parent = byId.get(condition.decision);
      if (!parent) addError(note.path, "missing-dependency", `Dependencia inexistente: ${condition.decision}`, [condition.decision]);
      else if (typeof condition.equals !== (parent.decision.type === "boolean" ? "boolean" : "string") ||
          (parent.decision.type === "select" && !allOptions(parent.decision).includes(String(condition.equals)))) {
        addError(note.path, "condition-type", `Condición incompatible con ${condition.decision}`, [condition.decision]);
      }
    }
    for (const review of note.decision.review_when_changed) {
      if (!byId.get(review.decision)) {
        addError(note.path, "missing-dependency", `Origen de revisión inexistente: ${review.decision}`, [review.decision]);
      }
    }
  }

  const visited = new Set<string>();
  const visiting: DecisionNote[] = [];
  const visit = (note: DecisionNote) => {
    const cycleStart = visiting.findIndex(item => item.path === note.path);
    if (cycleStart >= 0) {
      for (const member of visiting.slice(cycleStart)) {
        addError(member.path, "dependency-cycle", "Ciclo de dependencias.", visiting.slice(cycleStart).map(item => item.decision.id));
      }
      return;
    }
    if (visited.has(note.path)) return;
    visiting.push(note);
    for (const id of dependencyIds(note.decision)) {
      const parent = byId.get(id);
      if (parent) visit(parent);
    }
    visiting.pop();
    visited.add(note.path);
  };
  notes.forEach(visit);

  const evaluations = new Map<string, Evaluation>();
  const evaluate = (note: DecisionNote): Evaluation => {
    const cached = evaluations.get(note.path);
    if (cached) return cached;
    const finish = (situation: Situation, messages: string[] = []): Evaluation => {
      const result = { situation, messages };
      evaluations.set(note.path, result);
      return result;
    };
    const invalid = diagnostics.get(note.path);
    if (invalid) return finish("invalid", invalid.map(issue => issue.message));
    if (note.decision.status === "superseded") return finish("superseded");
    const blocked: string[] = [];
    const notApplicable: string[] = [];
    const stale: string[] = [];
    for (const id of [...new Set(dependencyConditions(note.decision).map(condition => condition.decision))]) {
      const parent = byId.get(id);
      if (!parent) return finish("invalid", [`Dependencia inexistente: ${id}`]);
      const parentEvaluation = evaluate(parent);
      if (parentEvaluation.situation !== "available" || parent.decision.status !== "accepted") {
        blocked.push(`Resolver o revisar ${id}`);
      } else {
        for (const condition of note.decision.applicable_when.filter(condition => condition.decision === id)) {
          if (parent.decision.answer !== condition.equals) notApplicable.push(`No se cumple la condición de ${id}`);
        }
      }
      if (note.decision.reviewed_dependencies[id] !== parent.decision.revision) {
        stale.push(`Revisar la revisión ${parent.decision.revision} de ${id}`);
      }
    }
    const reviewReasons: string[] = [];
    for (const review of note.decision.review_when_changed) {
      const parent = byId.get(review.decision);
      if (!parent) return finish("invalid", [`Dependencia de revisión inexistente: ${review.decision}`]);
      if (note.decision.reviewed_review_dependencies[review.decision] !== parent.decision.revision) {
        reviewReasons.push(`${review.reason} (origen ${review.decision}, revisión ${parent.decision.revision})`);
      }
    }
    stale.push(...reviewReasons);
    // A false prerequisite is sufficient to rule out an all-of form.
    if (notApplicable.length) return finish("not-applicable", [...notApplicable, ...stale]);
    if (blocked.length) return finish("blocked", [...blocked, ...stale]);
    const options = availableOptions(note.decision, notes);
    if (note.decision.type === "select" && !options.length) {
      return finish("not-applicable", ["No hay opciones para las respuestas actuales."]);
    }
    if (note.decision.type === "select" && typeof note.decision.answer === "string" &&
        !options.includes(note.decision.answer)) {
      return finish("needs-review", [`La respuesta «${note.decision.answer}» ya no está entre las opciones disponibles.`]);
    }
    if (note.decision.status === "accepted" && stale.length) return finish("needs-review", stale);
    return finish("available");
  };
  notes.forEach(evaluate);
  return { evaluations, byId, diagnostics };
}

export function revise(
  current: Decision,
  changes: Pick<Snapshot, "answer" | "status" | "reason">,
  notes: readonly DecisionNote[],
): Decision {
  if (current.status === "superseded") throw new Error("Una decisión sustituida no se puede editar desde el formulario.");
  const revised: Decision = {
    ...current,
    ...changes,
    revision: current.revision + 1,
    history: [...current.history, snapshotOf(current)],
    reviewed_dependencies: {},
    reviewed_review_dependencies: {},
  };
  if (changes.status === "accepted") {
    const analysis = analyze(notes);
    for (const id of dependencyIds(current)) {
      const parent = analysis.byId.get(id);
      if (!parent || analysis.evaluations.get(parent.path)?.situation !== "available" ||
          parent.decision.status !== "accepted" ||
          current.applicable_when.some(condition => condition.decision === id && parent.decision.answer !== condition.equals)) {
        throw new Error(`No se puede aceptar: resolver la condición de ${id}.`);
      }
      revised.reviewed_dependencies[id] = parent.decision.revision;
    }
    for (const review of current.review_when_changed) {
      const parent = analysis.byId.get(review.decision);
      if (!parent || analysis.evaluations.get(parent.path)?.situation !== "available" ||
          parent.decision.status !== "accepted") {
        throw new Error(`No se puede confirmar: el origen ${review.decision} debe ser vigente.`);
      }
      revised.reviewed_review_dependencies[review.decision] = parent.decision.revision;
    }
  }
  const parsed = decisionSchema.parse(revised);
  if (parsed.type === "select" && typeof parsed.answer === "string" &&
      !availableOptions(parsed, notes).includes(parsed.answer)) {
    throw new Error("Elige una de las opciones disponibles para las respuestas actuales.");
  }
  const candidateNotes = notes.map(note => note.decision.id === current.id ? { ...note, decision: parsed } : note);
  const candidateAnalysis = analyze(candidateNotes);
  const candidate = candidateNotes.find(note => note.decision.id === current.id);
  const situation = candidate ? candidateAnalysis.evaluations.get(candidate.path)?.situation : undefined;
  if (!situation || !["available", "needs-review"].includes(situation)) {
    throw new Error("No se puede guardar: la decisión es inválida, está bloqueada o no aplica.");
  }
  return parsed;
}

export function createDecision(
  id: string,
  topic: string,
  question: string,
  type: Decision["type"],
  options: string[],
  applicableWhen: Condition[],
  reason = "",
  optionsWhen: OptionsRule[] = [],
  required = true,
): Decision {
  return decisionSchema.parse({
    schema: 1, id, topic, question, type, options,
    answer: null, status: "proposed", revision: 1,
    applicable_when: applicableWhen, options_when: optionsWhen, required, reviewed_dependencies: {},
    reason, history: [],
  });
}

export function relevantDecisionNotes(note: DecisionNote, notes: readonly DecisionNote[]): DecisionNote[] {
  const selected = new Set<string>([note.path]);
  const visitDependencies = (current: DecisionNote) => {
    for (const id of dependencyIds(current.decision)) {
      for (const parent of notes.filter(candidate => candidate.decision.id === id)) {
        if (selected.has(parent.path)) continue;
        selected.add(parent.path);
        visitDependencies(parent);
      }
    }
  };
  const visitDependents = (current: DecisionNote) => {
    for (const child of notes.filter(candidate => dependencyIds(candidate.decision).includes(current.decision.id))) {
      if (selected.has(child.path)) continue;
      selected.add(child.path);
      visitDependents(child);
    }
  };
  visitDependencies(note);
  visitDependents(note);
  return notes.filter(candidate => selected.has(candidate.path));
}

export interface ChangeImpact {
  path: string;
  question: string;
  before: Situation;
  after: Situation;
  previousOptions: string[];
  options: string[];
  answer: Decision["answer"];
  answerUnavailable: boolean;
}

export function changeImpact(
  current: DecisionNote, revised: Decision, notes: readonly DecisionNote[],
): ChangeImpact[] {
  const before = analyze(notes);
  const next = notes.map(note => note.path === current.path ? { ...note, decision: revised } : note);
  const after = analyze(next);
  return notes.filter(note => note.path !== current.path).flatMap(note => {
    const previous = before.evaluations.get(note.path);
    const updated = after.evaluations.get(note.path);
    if (!previous || !updated) return [];
    const previousOptions = availableOptions(note.decision, notes);
    const options = availableOptions(note.decision, next);
    if (JSON.stringify(previous) === JSON.stringify(updated) &&
        JSON.stringify(previousOptions) === JSON.stringify(options)) return [];
    return [{
      path: note.path, question: note.decision.question,
      before: previous.situation, after: updated.situation,
      previousOptions, options, answer: note.decision.answer,
      answerUnavailable: note.decision.type === "select" &&
        typeof note.decision.answer === "string" && !options.includes(note.decision.answer),
    }];
  });
}

export function orderedQuestions(notes: readonly DecisionNote[], topic: string): DecisionNote[] {
  const byId = new Map(notes.map(note => [note.decision.id, note]));
  const visited = new Set<string>();
  const result: DecisionNote[] = [];
  const visit = (note: DecisionNote) => {
    if (visited.has(note.path)) return;
    visited.add(note.path);
    for (const id of dependencyIds(note.decision)) {
      const parent = byId.get(id);
      if (parent?.decision.topic === topic) visit(parent);
    }
    result.push(note);
  };
  notes.filter(note => note.decision.topic === topic).forEach(visit);
  return result;
}
