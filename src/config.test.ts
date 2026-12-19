import { describe, expect, it } from "vitest";
import { decisionsFolderFrom, isSafeVaultRelativePath, normalizeVaultRelativePath } from "./config";

describe("configuración del vault", () => {
  it("aplica valores heredados y normaliza rutas relativas", () => {
    expect(decisionsFolderFrom({})).toEqual({
      decisionsFolder: "Decisions",
      exclude: [],
      externalRoots: {},
    });
    expect(normalizeVaultRelativePath("./Preguntas//")).toBe("Preguntas");
  });

  it("rechaza rutas absolutas, .. y segmentos vacíos", () => {
    expect(isSafeVaultRelativePath("/outside")).toBe(false);
    expect(isSafeVaultRelativePath("../outside")).toBe(false);
    expect(isSafeVaultRelativePath("A//B")).toBe(false);
    expect(() => decisionsFolderFrom({ decisionsFolder: "../Preguntas" }))
      .toThrow("ruta relativa");
    expect(() => decisionsFolderFrom({ decisionsFolder: "Preguntas", exclude: ["../Indice.md"] }))
      .toThrow("exclusiones");
  });

  it("rechaza claves o campos futuros desconocidos", () => {
    expect(() => decisionsFolderFrom({ unknown: true })).toThrow();
  });
});
