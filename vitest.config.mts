import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [{
    name: "obsidian-test-host",
    resolveId(id) {
      // Obsidian supplies this module at runtime; each host test mocks it.
      if (id === "obsidian") return id;
    },
  }],
});
