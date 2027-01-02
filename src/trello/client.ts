import { AsyncLocalStorage } from "node:async_hooks";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { setTimeout as timerSleep } from "node:timers/promises";
import type { z } from "zod";
import type { Config } from "../config.js";
import {
  AuthError,
  type ErrorDetails,
  NotFoundError,
  PermissionError,
  RateLimitError,
  RequestCancelledError,
  TrelloApiError,
  ValidationError,
} from "../utils/errors.js";
import type { Logger } from "../utils/logger.js";
import { trelloIdentifierFromUrl } from "./identifiers.js";

const TRELLO_API_BASE_URL = "https://api.trello.com/1";
const DEFAULT_CAPACITY = 100;
const DEFAULT_REFILL_INTERVAL_MS = 10_000;
const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 100;
const DEFAULT_RETRY_MAX_DELAY_MS = 2_000;

type Fetcher = typeof fetch;

type LocalFileRequest = {
  fieldName?: string;
  filePath: string;
  filename?: string;
  mimeType?: string;
};

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: Record<string, unknown>;
  form?: Record<string, string | number | boolean | null | undefined>;
  file?: LocalFileRequest;
  resourceType?: string;
  resourceId?: string;
};

type RateLimitOptions = {
  capacity?: number;
  refillIntervalMs?: number;
};

type RetryOptions = {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
};

type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;
type FileReader = (
  path: string,
  options?: { signal?: AbortSignal },
) => Promise<Buffer<ArrayBuffer>>;

type TrelloClientOptions = {
  fetcher?: Fetcher;
  sleep?: Sleep;
  fileReader?: FileReader;
  random?: () => number;
  rateLimit?: RateLimitOptions;
  retry?: RetryOptions;
  logger?: Logger;
};

type RequestLogFields = {
  method: string;
  resourceType?: string;
  resourceId?: string;
};

type RequestScope = {
  logger: Logger;
  signal: AbortSignal | undefined;
};

class TokenBucket {
  private tokens: number;
  private updatedAt: number;

  public constructor(
    private readonly capacity: number,
    private readonly refillIntervalMs: number,
    private readonly sleep: Sleep,
  ) {
    this.tokens = capacity;
    this.updatedAt = Date.now();
  }

  public async take(
    signal?: AbortSignal,
    onWait?: (waitMs: number) => void,
  ): Promise<void> {
    if (signal?.aborted) throw new RequestCancelledError("Request cancelled.");
    this.refill();
    if (this.tokens > 0) {
      this.tokens -= 1;
      return;
    }
    const waitMs = Math.max(
      1,
      this.refillIntervalMs - (Date.now() - this.updatedAt),
    );
    onWait?.(waitMs);
    await abortableSleep(this.sleep, waitMs, signal);
    this.refill(true);
    this.tokens = Math.max(0, this.tokens - 1);
  }

  private refill(force = false): void {
    const now = Date.now();
    if (force || now - this.updatedAt >= this.refillIntervalMs) {
      this.tokens = this.capacity;
      this.updatedAt = now;
    }
  }
}

export class TrelloClient {
  private readonly fetcher: Fetcher;
  private readonly sleep: Sleep;
  private readonly fileReader: FileReader;
  private readonly random: () => number;
  private readonly bucket: TokenBucket;
  private readonly retry: Required<RetryOptions>;
  private readonly logger: Logger | undefined;
  private readonly requestScope = new AsyncLocalStorage<RequestScope>();

  public constructor(
    private readonly config: Pick<
      Config,
      "TRELLO_API_KEY" | "TRELLO_TOKEN" | "TRELLO_ATTACHMENT_UPLOAD_ROOT"
    >,
    options: TrelloClientOptions = {},
  ) {
    this.fetcher = options.fetcher ?? fetch;
    this.sleep =
      options.sleep ??
      (async (ms, signal) => {
        await timerSleep(ms, undefined, signal ? { signal } : undefined);
      });
    this.fileReader =
      options.fileReader ??
      ((path, readOptions) => readFile(path, readOptions));
    this.random = options.random ?? Math.random;
    this.retry = {
      maxAttempts: options.retry?.maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS,
      baseDelayMs: options.retry?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
      maxDelayMs: options.retry?.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
    };
    this.logger = options.logger;
    this.bucket = new TokenBucket(
      options.rateLimit?.capacity ?? DEFAULT_CAPACITY,
      options.rateLimit?.refillIntervalMs ?? DEFAULT_REFILL_INTERVAL_MS,
      this.sleep,
    );
  }

  public async withLogger<T>(
    logger: Logger,
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.requestScope.run({ logger, signal }, operation);
  }

  public async request<TSchema extends z.ZodType>(
    path: string,
    schema: TSchema,
    options: RequestOptions = {},
  ): Promise<z.infer<TSchema>> {
    const signal = this.requestScope.getStore()?.signal;
    const method = options.method ?? "GET";
    let upstreamAttempted = false;
    try {
      this.throwIfCancelled(signal, method, upstreamAttempted);
      const url = this.buildUrl(path, options.query);
      const init = await this.buildRequestInit(options, signal);
      const logger = this.requestLogger();
      const logFields = this.requestLogFields(options, init);
      this.throwIfCancelled(signal, method, upstreamAttempted);

      for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt += 1) {
        await this.bucket.take(signal, (waitMs) => {
          logger?.debug(
            {
              ...logFields,
              waitMs,
            },
            "trello rate limit wait",
          );
        });
        this.throwIfCancelled(signal, method, upstreamAttempted);

        let response: Response;
        try {
          upstreamAttempted = true;
          response = await this.fetcher(url, {
            ...init,
            ...(signal ? { signal } : {}),
          });
        } catch {
          if (signal?.aborted) {
            this.throwIfCancelled(signal, method, upstreamAttempted);
          }
          throw new TrelloApiError(0, "Unable to reach Trello API.");
        }

        this.throwIfCancelled(signal, method, upstreamAttempted);

        if (response.status === 429 && attempt < this.retry.maxAttempts) {
          const waitMs = this.backoffMs(attempt);
          logger?.warn(
            {
              ...logFields,
              statusCode: response.status,
              attempt,
              maxAttempts: this.retry.maxAttempts,
              waitMs,
            },
            "trello request rate limited; retrying",
          );
          this.discardResponseBody(response);
          await abortableSleep(this.sleep, waitMs, signal);
          continue;
        }

        if (response.status === 429) {
          logger?.warn(
            {
              ...logFields,
              statusCode: response.status,
              attempt,
              maxAttempts: this.retry.maxAttempts,
            },
            "trello request rate limit exceeded; retry attempts exhausted",
          );
        }

        if (!response.ok) {
          this.discardResponseBody(response);
          throw this.errorForResponse(response.status, options);
        }

        const data = await this.parseJson(response, signal);
        return schema.parse(data);
      }

      throw new RateLimitError(
        "Trello rate limit persisted after retries; try again later.",
      );
    } catch (error) {
      if (signal?.aborted) {
        this.throwIfCancelled(signal, method, upstreamAttempted);
      }
      throw error;
    }
  }

  public async requestConfiguredToken<TSchema extends z.ZodType>(
    schema: TSchema,
    options: Pick<RequestOptions, "query"> = {},
  ): Promise<z.infer<TSchema>> {
    return this.request(
      `/tokens/${encodeURIComponent(this.config.TRELLO_TOKEN)}`,
      schema,
      {
        ...(options.query ? { query: options.query } : {}),
        resourceType: "configured Trello token",
        resourceId: "configured token",
      },
    );
  }

  private buildUrl(path: string, query: RequestOptions["query"]): URL {
    const url = new URL(
      `${TRELLO_API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`,
    );
    url.searchParams.set("key", this.config.TRELLO_API_KEY);
    url.searchParams.set("token", this.config.TRELLO_TOKEN);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, value === null ? "null" : String(value));
      }
    }
    return url;
  }

  private async buildRequestInit(
    options: RequestOptions,
    signal: AbortSignal | undefined,
  ): Promise<RequestInit> {
    if (options.body && (options.file || options.form)) {
      throw new ValidationError(
        "Use either a JSON body or multipart form data, not both.",
      );
    }

    if (options.file || options.form) {
      const form = new FormData();
      for (const [key, value] of Object.entries(options.form ?? {})) {
        if (value !== undefined) {
          form.set(key, value === null ? "null" : String(value));
        }
      }

      if (options.file) {
        const { blob, filename } = await this.localFileBlob(
          options.file,
          signal,
        );
        form.set(options.file.fieldName ?? "file", blob, filename);
      }

      return {
        method: options.method ?? "GET",
        body: form,
      };
    }

    return {
      method: options.method ?? "GET",
      ...(options.body
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(options.body),
          }
        : {}),
    };
  }

  private async localFileBlob(
    file: LocalFileRequest,
    signal: AbortSignal | undefined,
  ): Promise<{ blob: Blob; filename: string }> {
    const root = this.config.TRELLO_ATTACHMENT_UPLOAD_ROOT;
    if (!root) {
      throw new ValidationError(
        "Local attachment uploads are disabled; set TRELLO_ATTACHMENT_UPLOAD_ROOT to a server-readable directory.",
      );
    }

    const rootPath = await this.checkedUploadRoot(root);
    const requestedPath = isAbsolute(file.filePath)
      ? file.filePath
      : join(rootPath, file.filePath);
    const filePath = await this.checkedUploadFilePath(rootPath, requestedPath);
    const bytes = await this.fileReader(
      filePath,
      signal ? { signal } : undefined,
    );
    const blob =
      file.mimeType === undefined
        ? new Blob([bytes])
        : new Blob([bytes], { type: file.mimeType });

    return {
      blob,
      filename: file.filename ?? basename(filePath),
    };
  }

  private async checkedUploadRoot(root: string): Promise<string> {
    let rootPath: string;
    try {
      rootPath = await realpath(root);
    } catch {
      throw new ValidationError(
        "TRELLO_ATTACHMENT_UPLOAD_ROOT must point to an existing directory.",
      );
    }

    const rootStats = await stat(rootPath);
    if (!rootStats.isDirectory()) {
      throw new ValidationError(
        "TRELLO_ATTACHMENT_UPLOAD_ROOT must point to a directory.",
      );
    }

    return rootPath;
  }

  private async checkedUploadFilePath(
    rootPath: string,
    requestedPath: string,
  ): Promise<string> {
    let filePath: string;
    try {
      filePath = await realpath(requestedPath);
    } catch {
      throw new ValidationError(
        "Attachment file must exist inside TRELLO_ATTACHMENT_UPLOAD_ROOT.",
      );
    }

    const relativePath = relative(rootPath, filePath);
    if (
      relativePath === "" ||
      relativePath.startsWith("..") ||
      isAbsolute(relativePath)
    ) {
      throw new ValidationError(
        "Attachment file must be inside TRELLO_ATTACHMENT_UPLOAD_ROOT.",
      );
    }

    const fileStats = await stat(filePath);
    if (!fileStats.isFile()) {
      throw new ValidationError("Attachment path must point to a file.");
    }

    return filePath;
  }

  private backoffMs(attempt: number): number {
    const exponentialDelayMs = this.retry.baseDelayMs * 2 ** (attempt - 1);
    const jitterMs = Math.floor(this.random() * this.retry.baseDelayMs);
    return Math.min(this.retry.maxDelayMs, exponentialDelayMs + jitterMs);
  }

  private requestLogger(): Logger | undefined {
    return this.requestScope.getStore()?.logger ?? this.logger;
  }

  private throwIfCancelled(
    signal: AbortSignal | undefined,
    method: string,
    upstreamAttempted: boolean,
  ): void {
    if (!signal?.aborted) return;
    const message =
      method !== "GET" && upstreamAttempted
        ? "Request cancelled; Trello may have completed the mutation."
        : upstreamAttempted
          ? "Trello read request cancelled."
          : "Trello request cancelled before dispatch.";
    throw new RequestCancelledError(message);
  }

  private requestLogFields(
    options: RequestOptions,
    init: RequestInit,
  ): RequestLogFields {
    const resourceId = options.resourceId
      ? safeLogResourceId(options.resourceId)
      : undefined;
    return {
      method: init.method ?? options.method ?? "GET",
      ...(options.resourceType ? { resourceType: options.resourceType } : {}),
      ...(resourceId ? { resourceId } : {}),
    };
  }

  private errorForResponse(status: number, options: RequestOptions): Error {
    if (status === 401) {
      return new AuthError(
        "Trello authentication failed; check TRELLO_API_KEY and TRELLO_TOKEN, then run auth_whoami or auth_token_info to confirm the configured member and token permissions.",
        this.errorDetails(status, options),
      );
    }
    if (status === 403) {
      return new PermissionError(
        `Trello denied access to ${this.resourceLabel(options)}; the configured token is valid but lacks the required permission. Confirm the authenticated member can access the relevant board or workspace and has the necessary role, including admin rights for admin-only operations.`,
        this.errorDetails(status, options),
      );
    }
    if (status === 404) {
      return new NotFoundError(
        `Trello ${this.resourceLabel(options)} was not found or is not visible to the configured token; check the identifier and confirm the authenticated member has access to the private board, workspace, or member resource.`,
        this.errorDetails(status, options),
      );
    }
    if (status === 429) {
      return new RateLimitError("Trello rate limit exceeded; try again later.");
    }
    return new TrelloApiError(
      status,
      `Trello API returned HTTP ${status}.`,
      this.errorDetails(status, options),
    );
  }

  private resourceLabel(options: RequestOptions): string {
    const resourceId = options.resourceId
      ? safeLogResourceId(options.resourceId)
      : undefined;
    return `${options.resourceType ?? "resource"}${resourceId ? ` ${resourceId}` : ""}`;
  }

  private errorDetails(status: number, options: RequestOptions): ErrorDetails {
    const resourceId = options.resourceId
      ? safeLogResourceId(options.resourceId)
      : undefined;
    return {
      status,
      resourceType: options.resourceType,
      ...(resourceId && resourceId !== "[redacted]" ? { resourceId } : {}),
    };
  }

  private async parseJson(
    response: Response,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const text = await this.readResponseText(response, signal);
    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new TrelloApiError(0, "Trello API returned invalid JSON.");
    }
  }

  private async readResponseText(
    response: Response,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    if (!response.body) return "";
    if (signal?.aborted) throw new RequestCancelledError("Request cancelled.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      while (true) {
        const chunk = await reader.read();
        if (signal?.aborted)
          throw new RequestCancelledError("Request cancelled.");
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      return text + decoder.decode();
    } catch {
      if (signal?.aborted)
        throw new RequestCancelledError("Request cancelled.");
      throw new TrelloApiError(0, "Unable to read Trello API response.");
    } finally {
      signal?.removeEventListener("abort", onAbort);
      reader.releaseLock();
    }
  }

  private discardResponseBody(response: Response): void {
    if (response.body && !response.body.locked) {
      void response.body.cancel().catch(() => undefined);
    }
  }
}

function abortableSleep(
  sleep: Sleep,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted)
    return Promise.reject(new RequestCancelledError("Request cancelled."));

  return new Promise<void>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      reject(new RequestCancelledError("Request cancelled."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void sleep(ms, signal).then(
      () => {
        cleanup();
        resolve();
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
    if (signal.aborted) onAbort();
  });
}

function safeLogResourceId(resourceId: string): string | undefined {
  const value = resourceId.trim();
  if (!value) {
    return undefined;
  }
  if (value === "configured token") return value;

  const urlIdentifier = trelloIdentifierFromUrl(value, ["b", "c", "w"]);
  const identifier = urlIdentifier ?? value;
  return /^[A-Za-z0-9_-]{1,128}$/.test(identifier) ? identifier : "[redacted]";
}
