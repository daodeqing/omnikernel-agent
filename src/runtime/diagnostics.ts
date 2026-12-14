/**
 * Minimal extension seam for a future real JSON-RPC stdio LSP client
 * (following anomalyco/opencode's decoupled language-server architecture).
 * Zero startup cost until a concrete provider is registered.
 */
export type DiagnosticSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface FileDiagnostic {
  filePath: string;
  line: number;
  column: number;
  severity: DiagnosticSeverity;
  message: string;
  code?: string | number;
  source?: string;
}

export interface DiagnosticProvider {
  readonly id: string;
  supports(filePath: string): boolean;
  diagnose(filePath: string, workspaceDir: string): Promise<FileDiagnostic[]>;
  dispose?(): Promise<void> | void;
}
