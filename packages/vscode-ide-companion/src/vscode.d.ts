declare module 'vscode' {
  export interface Disposable {
    dispose(): unknown;
  }

  export interface Event<T> {
    (
      listener: (e: T) => unknown,
      thisArgs?: unknown,
      disposables?: Disposable[],
    ): Disposable;
  }

  export class EventEmitter<T> implements Disposable {
    readonly event: Event<T>;
    fire(data: T): void;
    dispose(): void;
  }

  export interface Uri {
    readonly scheme: string;
    readonly authority: string;
    readonly path: string;
    readonly query: string;
    readonly fragment: string;
    readonly fsPath: string;
    toString(skipEncoding?: boolean): string;
    with(change: {
      scheme?: string;
      authority?: string;
      path?: string;
      query?: string;
      fragment?: string;
    }): Uri;
  }

  export namespace Uri {
    export function file(path: string): Uri;
    export function from(components: {
      scheme: string;
      authority?: string;
      path?: string;
      query?: string;
      fragment?: string;
    }): Uri;
    export function parse(value: string, strict?: boolean): Uri;
  }

  export interface Position {
    readonly line: number;
    readonly character: number;
  }

  export interface Range {
    readonly start: Position;
    readonly end: Position;
  }

  export interface Selection extends Range {
    readonly active: Position;
    readonly anchor: Position;
    readonly isEmpty: boolean;
  }

  export interface TextDocument {
    readonly uri: Uri;
    readonly fileName: string;
    readonly isUntitled: boolean;
    readonly languageId: string;
    getText(range?: Range): string;
  }

  export interface TextEditor {
    readonly document: TextDocument;
    readonly selection: Selection;
    readonly selections: readonly Selection[];
  }

  export interface WorkspaceFolder {
    readonly uri: Uri;
    readonly name: string;
    readonly index: number;
  }

  export interface TextDocumentContentProvider {
    readonly onDidChange?: Event<Uri>;
    provideTextDocumentContent(uri: Uri): string | Promise<string>;
  }

  export interface TabInputTextDiff {
    readonly original: Uri;
    readonly modified: Uri;
  }

  export interface Tab {
    readonly input: unknown;
    readonly isDirty: boolean;
    readonly isActive: boolean;
    readonly label: string;
  }

  export interface TabGroup {
    readonly tabs: readonly Tab[];
    readonly activeTab?: Tab;
  }

  export interface TabChangeEvent {
    readonly opened: readonly Tab[];
    readonly closed: readonly Tab[];
    readonly changed: readonly Tab[];
  }

  export interface TabGroups {
    readonly all: readonly TabGroup[];
    readonly onDidChangeTabs: Event<TabChangeEvent>;
    close(tab: Tab | readonly Tab[], preserveFocus?: boolean): Promise<boolean>;
  }

  export enum StatusBarAlignment {
    Left = 1,
    Right = 2,
  }

  export interface StatusBarItem extends Disposable {
    text: string;
    tooltip?: string;
    command?: string;
    show(): void;
    hide(): void;
  }

  export interface Terminal extends Disposable {
    show(preserveFocus?: boolean): void;
    sendText(text: string, shouldExecute?: boolean): void;
  }

  export interface OutputChannel extends Disposable {
    appendLine(value: string): void;
    show(preserveFocus?: boolean): void;
  }

  export interface EnvironmentVariableCollection {
    replace(variable: string, value: string): void;
    delete(variable: string): void;
    clear(): void;
  }

  export interface ExtensionContext {
    readonly subscriptions: Disposable[];
    readonly environmentVariableCollection: EnvironmentVariableCollection;
  }

  export namespace env {
    export const appName: string;
  }

  export namespace window {
    export const activeTextEditor: TextEditor | undefined;
    export const visibleTextEditors: readonly TextEditor[];
    export const tabGroups: TabGroups;
    export const onDidChangeActiveTextEditor: Event<TextEditor | undefined>;
    export const onDidChangeTextEditorSelection: Event<{
      readonly textEditor: TextEditor;
    }>;
    export function createOutputChannel(name: string): OutputChannel;
    export function createStatusBarItem(
      alignment?: StatusBarAlignment,
      priority?: number,
    ): StatusBarItem;
    export function createTerminal(name?: string): Terminal;
    export function showInformationMessage(
      message: string,
      ...items: string[]
    ): Promise<string | undefined>;
    export function showErrorMessage(
      message: string,
      ...items: string[]
    ): Promise<string | undefined>;
    export function showTextDocument(
      document: TextDocument,
      options?: { preview?: boolean; selection?: Range },
    ): Promise<TextEditor>;
  }

  export enum DiagnosticSeverity {
    Error = 0,
    Warning = 1,
    Information = 2,
    Hint = 3,
  }

  export interface Diagnostic {
    readonly range: Range;
    readonly message: string;
    readonly severity: DiagnosticSeverity;
    readonly source?: string;
    readonly code?: string | number | { value: string | number };
  }

  export namespace languages {
    export function getDiagnostics(resource: Uri): Diagnostic[];
    export function getDiagnostics(): Array<[Uri, Diagnostic[]]>;
  }

  export namespace workspace {
    export const workspaceFolders: readonly WorkspaceFolder[] | undefined;
    export const textDocuments: readonly TextDocument[];
    export const isTrusted: boolean;
    export const onDidOpenTextDocument: Event<TextDocument>;
    export const onDidCloseTextDocument: Event<TextDocument>;
    export const onDidChangeWorkspaceFolders: Event<unknown>;
    export const onDidGrantWorkspaceTrust: Event<void>;
    export function registerTextDocumentContentProvider(
      scheme: string,
      provider: TextDocumentContentProvider,
    ): Disposable;
    export function openTextDocument(uri: Uri): Promise<TextDocument>;
  }

  export namespace commands {
    export function registerCommand(
      command: string,
      callback: (...args: unknown[]) => unknown,
    ): Disposable;
    export function executeCommand<T = unknown>(
      command: string,
      ...rest: unknown[]
    ): Promise<T>;
  }
}
