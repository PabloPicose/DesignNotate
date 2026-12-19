import { describe, expect, it } from "vitest";
import { analyze, availableOptions, changeImpact, createDecision, decisionSchema, orderedQuestions, revise, snapshotOf } from "./domain";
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
