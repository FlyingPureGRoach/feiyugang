export class WorkspaceError extends Error {
  constructor(message, { code = 'ws-error', exitCode = 2, path = null, line = null, details = null } = {}) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.exitCode = exitCode;
    this.path = path;
    this.line = line;
    this.details = details;
  }
}

export function fail(code, message, extra = {}) {
  throw new WorkspaceError(message, { code, ...extra });
}

export function errorMessage(error) {
  if (error instanceof WorkspaceError) {
    const where = [error.path, error.line ? `第 ${error.line} 行` : null].filter(Boolean).join(' ');
    return `${where ? `[${where}] ` : ''}${error.message}`;
  }
  return error?.stack || String(error);
}
