import "obsidian";
import type { EventRef } from "obsidian";

declare module "obsidian" {
  interface MetadataCache {
    on(name: "dataview:index-ready", callback: () => unknown): EventRef;
    on(name: "dataview:metadata-change", callback: (...args: unknown[]) => unknown): EventRef;
  }
}
