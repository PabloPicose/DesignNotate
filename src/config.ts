import { z } from "zod";

export const vaultConfigSchema = z.strictObject({
  decisionsFolder: z.string().trim().min(1).default("Decisions"),
  exclude: z.array(z.string().trim().min(1)).default([]),
  externalRoots: z.record(z.string(), z.string()).default({}),
});

export type VaultConfig = z.infer<typeof vaultConfigSchema>;

export function normalizeVaultRelativePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "");
}

export function isSafeVaultRelativePath(path: string): boolean {
  if (path.includes("//") || path.includes("\\\\")) return false;
  const normalized = normalizeVaultRelativePath(path);
  return normalized.length > 0 && !normalized.startsWith("/") &&
    !normalized.split("/").includes("..") &&
    !normalized.split("/").some(segment => segment === "");
}

export function decisionsFolderFrom(value: unknown): VaultConfig {
  const parsed = vaultConfigSchema.parse(value);
  if (!isSafeVaultRelativePath(parsed.decisionsFolder)) {
    throw new Error("decisionsFolder debe ser una ruta relativa dentro del vault.");
  }
  if (parsed.exclude.some(path => !isSafeVaultRelativePath(path))) {
    throw new Error("Las exclusiones deben ser rutas relativas dentro del vault.");
  }
  return {
    decisionsFolder: normalizeVaultRelativePath(parsed.decisionsFolder),
    exclude: parsed.exclude.map(normalizeVaultRelativePath),
    externalRoots: parsed.externalRoots,
  };
}
