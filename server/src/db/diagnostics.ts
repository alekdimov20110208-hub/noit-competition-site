import { EnvironmentError } from "../config/env.ts";

export type DatabaseDiagnostic =
  | "IDENTITY_MISMATCH" | "RUNTIME_ROLE_MISMATCH"
  | "POOL_SATURATED" | "CONNECTION_ACQUISITION_TIMEOUT"
  | "CONNECTION_ACQUISITION_FAILED" | "CONNECTION_LOST"
  | "VERIFICATION_QUERY_FAILED" | "LOCK_TIMEOUT" | "CONCURRENT_CONFLICT";

export class DatabaseDiagnosticError extends EnvironmentError {
  readonly code: DatabaseDiagnostic;
  constructor(code: DatabaseDiagnostic) {
    super("Production database identity verification failed. " + code);
    this.name = "DatabaseDiagnosticError";
    this.code = code;
  }
}

// Only fixed categories leave this boundary. Raw driver messages, SQL text,
// connection strings, parameters and credentials are never returned or logged.
export function databaseDiagnostic(error: unknown): DatabaseDiagnostic | undefined {
  if (error instanceof DatabaseDiagnosticError) return error.code;
  const e = error as { code?: string; name?: string; message?: string } | null;
  if (e?.name === "DatabaseBusyError") return "POOL_SATURATED";
  if (e?.code === "55P03") return "LOCK_TIMEOUT";
  if (["40P01", "40001"].includes(e?.code ?? "")) return "CONCURRENT_CONFLICT";
  if (e?.code?.startsWith("08") || ["ECONNRESET", "ECONNREFUSED", "EPIPE", "57P01", "57P02", "57P03"].includes(e?.code ?? ""))
    return "CONNECTION_LOST";
  if (["timeout exceeded when trying to connect", "Connection terminated due to connection timeout"].includes(e?.message ?? ""))
    return "CONNECTION_ACQUISITION_TIMEOUT";
  return undefined;
}

export function databaseFailure(error: unknown, fallback: DatabaseDiagnostic) {
  return error instanceof DatabaseDiagnosticError ? error :
    new DatabaseDiagnosticError(databaseDiagnostic(error) ?? fallback);
}

export function transientDatabaseFailure(code: DatabaseDiagnostic) {
  return !["IDENTITY_MISMATCH", "RUNTIME_ROLE_MISMATCH"].includes(code);
}
