import { describe, expect, it } from "vitest";
import { analyze, availableOptions, changeImpact, createDecision, decisionSchema, orderedQuestions, relevantDecisionNotes, revise, snapshotOf } from "./domain";
import type { Decision, DecisionNote } from "./domain";

function note(decision: Decision): DecisionNote {
  return { path: `Decisions/${decision.id}.md`, decision };
}

function employment(): Decision {
  return createDecision("empleo.trabaja", "ejemplo", "¿Trabajas?", "boolean", [], [], "Definir la situación laboral.");
}

function payday(): Decision {
  return createDecision("empleo.cobro", "ejemplo", "¿Cuándo cobras?", "text", [],
    [{ decision: "empleo.trabaja", equals: true }], "Solo si trabajo.");
}

function accept(current: Decision, answer: Decision["answer"], notes: DecisionNote[]): Decision {
  return revise(current, { answer, status: "accepted", reason: "Respuesta confirmada." }, notes);
}

function situation(decision: Decision, notes: DecisionNote[]) {
  return analyze(notes).evaluations.get(note(decision).path)?.situation;
}

describe("formularios condicionales", () => {
  it("distingue pendiente, propuesta y no aplicable sin confundir false con null", () => {
    const parent = employment();
    const child = payday();
    const initial = [note(parent), note(child)];
    expect(situation(child, initial)).toBe("blocked");
    const proposal = revise(parent, { answer: true, status: "proposed", reason: "Por confirmar." }, initial);
    expect(situation(child, [note(proposal), note(child)])).toBe("blocked");
    const accepted = accept(proposal, false, [note(proposal), note(child)]);
    expect(situation(child, [note(accepted), note(child)])).toBe("not-applicable");
    expect(accepted.answer).toBe(false);
  });

  describe("opciones por profesión", () => {
    function profession() {
      return createDecision("oficio", "oficios", "¿De qué trabajas?", "select", ["Informático", "Herrero"], []);
    }

    function tool() {
      return createDecision("herramienta", "oficios", "¿Cuál es tu herramienta principal?", "select", [], [], "", [
        { when: [{ decision: "oficio", equals: "Informático" }], options: ["VSCode", "NVIM"] },
        { when: [{ decision: "oficio", equals: "Herrero" }], options: ["Martillo", "Soldador"] },
      ]);
    }

    it("ofrece opciones de una sola pregunta según la profesión aceptada", () => {
      let parent = profession();
      const child = tool();
      expect(situation(child, [note(parent), note(child)])).toBe("blocked");
      parent = accept(parent, "Informático", [note(parent), note(child)]);
      expect(availableOptions(child, [note(parent), note(child)])).toEqual(["VSCode", "NVIM"]);
      parent = accept(parent, "Herrero", [note(parent), note(child)]);
      expect(availableOptions(child, [note(parent), note(child)])).toEqual(["Martillo", "Soldador"]);
    });

    it("anticipa el cambio de opciones sin borrar la respuesta anterior ni modificar las notas", () => {
      let parent = profession();
      let child = tool();
      parent = accept(parent, "Informático", [note(parent), note(child)]);
      child = accept(child, "VSCode", [note(parent), note(child)]);
      const notes = [note(parent), note(child)];
      const original = JSON.stringify(notes);
      const changed = accept(parent, "Herrero", notes);
      const impacts = changeImpact(note(parent), changed, notes);
      expect(impacts).toHaveLength(1);
      expect(impacts[0]).toMatchObject({
        after: "needs-review", options: ["Martillo", "Soldador"], answer: "VSCode", answerUnavailable: true,
      });
      expect(JSON.stringify(notes)).toBe(original);
      expect(() => accept(child, "VSCode", [note(changed), note(child)])).toThrow("opciones disponibles");
      const reviewed = accept(child, "Martillo", [note(changed), note(child)]);
      expect(reviewed.history.at(-1)?.answer).toBe("VSCode");
      expect(situation(reviewed, [note(changed), note(reviewed)])).toBe("available");
    });

    it("valida las dependencias de opciones y ordena la navegación antes de sus preguntas", () => {
      const parent = profession();
      const child = tool();
      expect(orderedQuestions([note(child), note(parent)], "oficios").map(item => item.decision.id))
        .toEqual(["oficio", "herramienta"]);
      expect(situation(child, [note(child)])).toBe("invalid");
      const cyclic = { ...parent, applicable_when: [{ decision: child.id, equals: "VSCode" }] };
      expect(situation(child, [note(cyclic), note(child)])).toBe("invalid");
      expect(situation(cyclic, [note(cyclic), note(child)])).toBe("invalid");
    });

    it("permite motivos vacíos y saltar preguntas opcionales sin relajar las obligatorias", () => {
      const optional = createDecision("comentario", "oficios", "Comentario", "text", [], [], "", [], false);
      const accepted = revise(optional, { answer: null, status: "accepted", reason: "" }, [note(optional)]);
      expect(accepted.answer).toBeNull();
      expect(accepted.reason).toBe("");
      const mandatory = profession();
      expect(() => revise(mandatory, { answer: null, status: "accepted", reason: "" }, [note(mandatory)])).toThrow();
    });
  });

  it("conserva la fecha al pasar Sí → No → Sí y exige revisión explícita", () => {
    let parent = employment();
    let child = payday();
    parent = accept(parent, true, [note(parent), note(child)]);
    child = accept(child, "Día 25", [note(parent), note(child)]);
    expect(situation(child, [note(parent), note(child)])).toBe("available");

    parent = accept(parent, false, [note(parent), note(child)]);
    expect(situation(child, [note(parent), note(child)])).toBe("not-applicable");
    expect(child.answer).toBe("Día 25");
    parent = accept(parent, true, [note(parent), note(child)]);
    expect(situation(child, [note(parent), note(child)])).toBe("needs-review");

    child = accept(child, child.answer, [note(parent), note(child)]);
    expect(situation(child, [note(parent), note(child)])).toBe("available");
    expect(child.reviewed_dependencies[parent.id]).toBe(parent.revision);
    expect(child.history.at(-1)?.answer).toBe("Día 25");
  });

  it("propaga la revisión pendiente y bloquea a los descendientes", () => {
    let parent = employment();
    let child = payday();
    let grandchild = createDecision("empleo.plan", "ejemplo", "¿Qué ahorro?", "text", [],
      [{ decision: child.id, equals: "Día 25" }], "Depende del cobro.");
    parent = accept(parent, true, [note(parent), note(child), note(grandchild)]);
    child = accept(child, "Día 25", [note(parent), note(child), note(grandchild)]);
    grandchild = accept(grandchild, "100", [note(parent), note(child), note(grandchild)]);
    parent = accept(parent, true, [note(parent), note(child), note(grandchild)]);
    expect(situation(child, [note(parent), note(child), note(grandchild)])).toBe("needs-review");
    expect(situation(grandchild, [note(parent), note(child), note(grandchild)])).toBe("blocked");
  });

  it("no permite aceptar ni editar una respuesta que no aplica", () => {
    let parent = employment();
    const child = payday();
    parent = accept(parent, false, [note(parent), note(child)]);
    expect(() => accept(child, "Día 25", [note(parent), note(child)])).toThrow("No se puede aceptar");
    expect(() => revise(child, { answer: "Día 25", status: "proposed", reason: "Cambio." },
      [note(parent), note(child)])).toThrow("no aplica");
  });
});

describe("validación e historial", () => {
  it("calcula el cierre relevante sin bloquear cambios ajenos al borrador", () => {
    const parent = accept(employment(), true, [note(employment())]);
    const child = accept(payday(), "Día 25", [note(parent), note(payday())]);
    const unrelated = createDecision("extra.unrelacionado", "Otro", "¿Otra cosa?", "text", [], []);
    const relevant = relevantDecisionNotes(note(child), [note(parent), note(child), note(unrelated)]);
    expect(relevant.map(item => item.decision.id)).toEqual(["empleo.trabaja", "empleo.cobro"]);
  });

  it("marca una decisión para revisión por cambios externos independientes de sus opciones", () => {
    let engine = createDecision("storage.engine", "Storage", "¿Qué motor?", "select", ["SQLite", "PostgreSQL"], []);
    let restore = createDecision("ops.backup", "Operaciones", "¿Cómo restaurar?", "text", [], []);
    restore = decisionSchema.parse({
      ...restore,
      review_when_changed: [{ decision: engine.id, reason: "El motor puede cambiar la restauración." }],
    });
    engine = accept(engine, "SQLite", [note(engine), note(restore)]);
    restore = accept(restore, "Restaurar el archivo local", [note(engine), note(restore)]);
    engine = accept(engine, "PostgreSQL", [note(engine), note(restore)]);
    expect(situation(restore, [note(engine), note(restore)])).toBe("needs-review");
    expect(situation(restore, [note(engine), note(restore)])).toBe("needs-review");
    const confirmed = accept(restore, "Restaurar el archivo local", [note(engine), note(restore)]);
    expect(confirmed.answer).toBe("Restaurar el archivo local");
    expect(confirmed.revision).toBe(3);
  });

  it("R1-R6 conserva el historial, separa bloqueos y rechaza ciclos de revisión", () => {
    let engine = createDecision("storage.engine", "Storage", "¿Qué motor?", "select", ["SQLite", "PostgreSQL"], []);
    let restore = createDecision("ops.backup", "Operaciones", "¿Cómo restaurar?", "text", [], []);
    restore = decisionSchema.parse({
      ...restore,
      review_when_changed: [{ decision: engine.id, reason: "El motor puede cambiar la restauración." }],
    });
    let client = createDecision("storage.client", "Storage", "¿Qué cliente?", "select", ["DB Browser", "psql"], []);
    client = decisionSchema.parse({
      ...client,
      applicable_when: [{ decision: engine.id, equals: "PostgreSQL" }],
    });

    engine = accept(engine, "SQLite", [note(engine), note(restore), note(client)]);
    restore = accept(restore, "Restaurar el archivo local", [note(engine), note(restore), note(client)]);
    engine = accept(engine, "PostgreSQL", [note(engine), note(restore), note(client)]);
    client = accept(client, "DB Browser", [note(engine), note(restore), note(client)]);

    expect(situation(restore, [note(engine), note(restore), note(client)])).toBe("needs-review");
    const confirmedRestore = accept(restore, "Restaurar el archivo local", [note(engine), note(restore), note(client)]);
    expect(confirmedRestore.history.at(-1)?.answer).toBe("Restaurar el archivo local");
    expect(situation(client, [note(engine), note(confirmedRestore), note(client)])).toBe("available");

    engine = accept(engine, "SQLite", [note(engine), note(confirmedRestore), note(client)]);
    expect(situation(confirmedRestore, [note(engine), note(confirmedRestore), note(client)])).toBe("needs-review");

    const descendant = createDecision("ops.restore.test", "Operaciones", "¿Qué prueba ejecutar?", "text", [],
      [{ decision: restore.id, equals: "Restaurar el archivo local" }]);
    expect(situation(descendant, [note(engine), note(restore), note(descendant)])).not.toBe("available");

    const missing = decisionSchema.parse({
      ...restore, id: "ops.missing", review_when_changed: [{ decision: "no.existe", reason: "Origen ausente." }],
    });
    expect(situation(missing, [note(missing)])).toBe("invalid");

    const self = decisionSchema.parse({
      ...restore, id: "ops.self", review_when_changed: [{ decision: "ops.self", reason: "Autorreferencia." }],
    });
    expect(situation(self, [note(self)])).toBe("invalid");

    const cycleA = decisionSchema.parse({
      ...restore, id: "ops.a", review_when_changed: [{ decision: "ops.b", reason: "A depende de B." }],
    });
    const cycleB = decisionSchema.parse({
      ...restore, id: "ops.b", review_when_changed: [{ decision: "ops.a", reason: "B depende de A." }],
    });
    expect(analyze([note(cycleA), note(cycleB)]).diagnostics.size).toBeGreaterThan(0);
  });

  it("detecta referencias inexistentes, IDs duplicados y condiciones de tipo incorrecto", () => {
    const child = payday();
    expect(situation(child, [note(child)])).toBe("invalid");
    const parent = employment();
    const duplicate = { path: "Decisions/otro.md", decision: parent };
    const notes = [note(parent), duplicate, note(child)];
    expect(situation(parent, notes)).toBe("invalid");
    expect(analyze(notes).evaluations.get(duplicate.path)?.situation).toBe("invalid");
    expect(situation(child, notes)).toBe("blocked");
    const wrong = { ...child, applicable_when: [{ decision: parent.id, equals: "Sí" }] };
    expect(situation(wrong, [note(parent), note(wrong)])).toBe("invalid");
  });

  it("detecta ciclos y bloquea a quienes dependen de ellos", () => {
    const first = { ...employment(), applicable_when: [{ decision: "otro", equals: true }] };
    const second = { ...employment(), id: "otro", applicable_when: [{ decision: first.id, equals: true }] };
    const child = payday();
    const notes = [note(first), note(second), note(child)];
    expect(situation(first, notes)).toBe("invalid");
    expect(situation(second, notes)).toBe("invalid");
    expect(situation(child, notes)).toBe("blocked");
  });

  it("migra relaciones antiguas vacías y rechaza relaciones duplicadas", () => {
    const engine = createDecision("storage.engine", "Storage", "Motor", "select", ["SQLite", "PostgreSQL"], []);
    const restore = createDecision("ops.backup", "Operaciones", "Restaurar", "text", [], []);
    const oldRestore = {
      ...restore,
      review_when_changed: undefined,
      reviewed_review_dependencies: undefined,
    };
    const migrated = decisionSchema.parse(oldRestore);
    expect(migrated.review_when_changed).toEqual([]);
    expect(migrated.reviewed_review_dependencies).toEqual({});

    const duplicated = {
      ...restore,
      review_when_changed: [
        { decision: engine.id, reason: "Primer motivo." },
        { decision: engine.id, reason: "Segundo motivo." },
      ],
    };
    expect(decisionSchema.safeParse(duplicated).success).toBe(false);
  });

  it("rechaza respuestas incompatibles, selecciones inválidas e historiales incompletos", () => {
    const parent = employment();
    expect(decisionSchema.safeParse({ ...parent, answer: "No" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...parent, revision: 2 }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...parent, status: "accepted" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...parent, options: ["Sí"] }).success).toBe(false);
    const select = createDecision("motor", "juego", "Motor", "select", ["Godot", "Unity"], [], "Elegir motor.");
    expect(decisionSchema.safeParse({ ...select, answer: "Otro" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...select, answer: "  " }).success).toBe(false);
    expect(() => createDecision("motor", "juego", "Motor", "select", ["Godot", "Godot"], [], "Motivo.")).toThrow();
  });

  it("normaliza project antiguo a topic sin permitir dos identidades de tema", () => {
    const current = employment();
    const { topic, ...rest } = current;
    const migrated = decisionSchema.parse({ ...rest, project: topic });
    expect(migrated.topic).toBe(topic);
    expect(migrated).not.toHaveProperty("project");
    expect(decisionSchema.safeParse({ ...current, project: "otro" }).success).toBe(false);
  });

  it("detecta cambios externos solo con las revisiones persistidas", () => {
    let parent = employment();
    let child = payday();
    parent = accept(parent, true, [note(parent), note(child)]);
    child = accept(child, "Día 25", [note(parent), note(child)]);
    const externallyEdited = decisionSchema.parse({
      ...parent, revision: parent.revision + 1,
      history: [...parent.history, snapshotOf(parent)], reason: "Nuevo contrato, misma respuesta.",
    });
    const restoredNotes = [externallyEdited, child].map(decision =>
      note(decisionSchema.parse(JSON.parse(JSON.stringify(decision)))));
    expect(situation(child, restoredNotes)).toBe("needs-review");
  });

  it("conserva snapshots independientes sin modificar la decisión anterior", () => {
    const parent = employment();
    const revised = accept(parent, true, [note(parent)]);
    expect(parent.answer).toBeNull();
    expect(parent.history).toEqual([]);
    expect(revised.history).toEqual([snapshotOf(parent)]);
    expect(revised.revision).toBe(2);
  });
});
