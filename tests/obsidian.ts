import { vi } from "vitest";

export const notices = { count: 0 };
interface ElementOptions {
  cls?: string;
  text?: string;
  attr?: Record<string, string>;
  type?: string;
}
function create(parent: HTMLElement, tag: string, options: ElementOptions = {}) {
  const element = document.createElement(tag);
  if (options.text) element.textContent = options.text;
  if (options.cls) element.className = options.cls;
  for (const [name, value] of Object.entries(options.attr ?? {})) element.setAttribute(name, value);
  if (options.type) element.setAttribute("type", options.type);
  parent.appendChild(element);
  return element;
}
Object.defineProperties(HTMLElement.prototype, {
  createEl: { configurable: true, value(this: HTMLElement, tag: string, options?: ElementOptions) { return create(this, tag, options); } },
  createDiv: { configurable: true, value(this: HTMLElement, options?: ElementOptions) { return create(this, "div", options); } },
  createSpan: { configurable: true, value(this: HTMLElement, options?: ElementOptions) { return create(this, "span", options); } },
  empty: { configurable: true, value(this: HTMLElement) { this.replaceChildren(); } },
  setText: { configurable: true, value(this: HTMLElement, text: string) { this.textContent = text; } },
  addClass: { configurable: true, value(this: HTMLElement, name: string) { this.classList.add(name); } },
});
export class TFile {
  path: string;
  constructor(path = "") { this.path = path; }
}
export class App {
  vault = { on: vi.fn(), getAbstractFileByPath: vi.fn(() => null) };
  metadataCache = { on: vi.fn(), getFileCache: vi.fn(() => null) };
  workspace = { openLinkText: vi.fn(async () => {}) };
}
export class WorkspaceLeaf {}
export class Modal {
  app: unknown;
  modalEl = document.createElement("div");
  titleEl = document.createElement("h2");
  contentEl = document.createElement("div");
  constructor(app: unknown) {
    this.app = app;
    this.modalEl.className = "modal";
    this.modalEl.append(this.titleEl, this.contentEl);
  }
  onOpen() {}
  onClose() {}
  open() { document.body.append(this.modalEl); this.onOpen(); }
  close() { this.onClose(); this.modalEl.remove(); }
}
export class SuggestModal extends Modal {
  setPlaceholder(_text: string) {}
  onChooseSuggestion(_topic: string) {}
  open() { openedSuggestion(this); super.open(); }
}
export const openedSuggestion = vi.fn<(modal: SuggestModal) => void>();
class Component {
  private cleanup: (() => void)[] = [];
  register(callback: () => void) { this.cleanup.push(callback); }
  registerEvent(_event: unknown) {}
  onload() {}
  onunload() {}
  load() { this.onload(); }
  unload() {
    this.onunload();
    for (const callback of this.cleanup.splice(0)) callback();
  }
}
export class Plugin extends Component {
  app: App;
  constructor(app: App) { super(); this.app = app; }
  registerView = vi.fn();
  addRibbonIcon = vi.fn();
  addCommand = vi.fn();
  registerMarkdownCodeBlockProcessor = vi.fn();
}
export class MarkdownRenderChild extends Component {
  containerEl: HTMLElement;
  constructor(container: HTMLElement) { super(); this.containerEl = container; }
}
export class ItemView {
  contentEl = document.createElement("div");
  app = new App();
  constructor(_leaf: unknown) {}
}
export class Notice { constructor() { notices.count++; } }
export class ButtonComponent {
  buttonEl: HTMLButtonElement;
  constructor(parent: HTMLElement) {
    this.buttonEl = document.createElement("button");
    parent.append(this.buttonEl);
  }
  setButtonText(text: string) { this.buttonEl.textContent = text; return this; }
  setDisabled(value: boolean) { this.buttonEl.disabled = value; return this; }
  setCta() { this.buttonEl.classList.add("mod-cta"); return this; }
  onClick(callback: () => void) { this.buttonEl.addEventListener("click", callback); return this; }
}
class DropdownComponent {
  selectEl: HTMLSelectElement;
  constructor(parent: HTMLElement) { this.selectEl = document.createElement("select"); parent.append(this.selectEl); }
  addOptions(options: Record<string, string>) {
    for (const [value, label] of Object.entries(options)) this.addOption(value, label);
    return this;
  }
  addOption(value: string, label: string) {
    const option = document.createElement("option");
    option.value = value; option.textContent = label; this.selectEl.append(option);
    return this;
  }
  setValue(value: string) { this.selectEl.value = value; return this; }
  onChange(callback: (value: string) => void) {
    this.selectEl.addEventListener("change", () => { callback(this.selectEl.value); });
    return this;
  }
}
class TextInput {
  inputEl: HTMLInputElement | HTMLTextAreaElement;
  constructor(parent: HTMLElement, multiline = false) {
    this.inputEl = document.createElement(multiline ? "textarea" : "input");
    parent.append(this.inputEl);
  }
  setValue(value: string) { this.inputEl.value = value; return this; }
  onChange(callback: (value: string) => void) {
    this.inputEl.addEventListener("input", () => { callback(this.inputEl.value); });
    return this;
  }
}
export class Setting {
  nameEl = document.createElement("div");
  private readonly element: HTMLElement;
  constructor(parent: HTMLElement) { this.element = create(parent, "div"); this.element.append(this.nameEl); }
  setName(text: string) { this.nameEl.textContent = text; return this; }
  setDesc(text: string) { create(this.element, "p", { text }); return this; }
  addText(callback: (input: TextInput) => void) { callback(new TextInput(this.element)); return this; }
  addTextArea(callback: (input: TextInput) => void) { callback(new TextInput(this.element, true)); return this; }
  addButton(callback: (button: ButtonComponent) => void) { callback(new ButtonComponent(this.element)); return this; }
  addToggle(callback: (input: { setValue: (value: boolean) => { onChange: (listener: (value: boolean) => void) => void } }) => void) {
    const input = document.createElement("input");
    input.type = "checkbox";
    this.element.append(input);
    callback({ setValue(value) {
      input.checked = value;
      return { onChange(listener) { input.onchange = () => listener(input.checked); } };
    } });
    return this;
  }
  addDropdown(callback: (dropdown: DropdownComponent) => void) { callback(new DropdownComponent(this.element)); return this; }
}
