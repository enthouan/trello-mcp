import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { ZodError } from "zod";

export type ErrorDetails = Record<
  string,
  string | number | boolean | undefined
>;

export class AppError extends Error {
  public readonly details: ErrorDetails | undefined;

  public constructor(message: string, details?: ErrorDetails) {
    super(message);
    this.name = new.target.name;
    this.details = details;
  }
}

export class ConfigError extends AppError {}
export class ValidationError extends AppError {}
export class RequestCancelledError extends AppError {}
export class AuthError extends AppError {}
export class PermissionError extends AppError {}
export class NotFoundError extends AppError {}
export class RateLimitError extends AppError {}

export class TrelloApiError extends AppError {
  public readonly status: number;

  public constructor(status: number, message: string, details?: ErrorDetails) {
    super(message, details);
    this.status = status;
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof ZodError) {
    return new ValidationError("Input or response validation failed.", {
      issues: error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    });
  }
  // Unclassified errors can contain filesystem paths, upstream response
  // fragments, authenticated URLs, or request values. Known AppErrors above
  // retain their actionable safe messages; unknown errors get a fixed one.
  return new AppError("Tool operation failed.");
}

export function toMcpError(error: unknown): ProtocolError {
  const appError = toAppError(error);
  const details = safeMcpErrorDetails(appError.details);
  if (appError instanceof ValidationError) {
    return new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      appError.message,
      details,
    );
  }
  if (appError instanceof AuthError) {
    return new ProtocolError(
      ProtocolErrorCode.InvalidRequest,
      appError.message,
      details,
    );
  }
  if (appError instanceof PermissionError) {
    return new ProtocolError(
      ProtocolErrorCode.InvalidRequest,
      appError.message,
      details,
    );
  }
  if (appError instanceof NotFoundError) {
    return new ProtocolError(
      ProtocolErrorCode.InvalidRequest,
      appError.message,
      details,
    );
  }
  if (appError instanceof RateLimitError) {
    return new ProtocolError(
      ProtocolErrorCode.InternalError,
      appError.message,
      details,
    );
  }
  if (appError instanceof TrelloApiError) {
    return new ProtocolError(
      ProtocolErrorCode.InternalError,
      appError.message,
      details,
    );
  }
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    appError.message,
    details,
  );
}

function safeMcpErrorDetails(
  details: ErrorDetails | undefined,
): ErrorDetails | undefined {
  if (!details) return undefined;
  const safe: ErrorDetails = {};
  if (typeof details.status === "number") safe.status = details.status;
  if (typeof details.resourceType === "string")
    safe.resourceType = details.resourceType;
  return Object.keys(safe).length > 0 ? safe : undefined;
}
