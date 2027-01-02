import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Client,
  StreamableHTTPClientTransport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { allTools } from "../../src/trello/tools.js";
import { expectedToolDefinitions, inspectDiscovery } from "./mcp-discovery.js";

export type ProbeTransport = "stdio" | "http";
export type ProbeMode = "legacy" | "modern";
export type ProbeStatus = "passed" | "failed";
export type ProbeFailureStage =
  "startup" | "initialize" | "discovery" | "call" | "shutdown";

export type ProtocolProbeEvidence = {
  mode: ProbeMode;
  protocolEra: "legacy" | "modern" | "unknown";
  protocolVersion: string | null;
  status: ProbeStatus;
  transport: ProbeTransport;
  toolCount: number;
  failureStage?: ProbeFailureStage;
};

export type ProtocolProbeOptions = {
  boardId: string;
  credentials: {
    TRELLO_API_KEY: string;
    TRELLO_TOKEN: string;
  };
  entrypoint?: string;
  cwd?: string;
  expectedVersion?: string;
  /** Test-only server environment additions for synthetic fetch interception. */
  fixtureEnvironment?: Record<string, string>;
  timeoutMs?: number;
};

const MODES: readonly ProbeMode[] = ["legacy", "modern"];
const TRANSPORTS: readonly ProbeTransport[] = ["stdio", "http"];
const PROBE_COUNT = MODES.length * TRANSPORTS.length;
const PROBE_TOOL = "board_field_get";
const PROBE_FIELD = "closed";
const DEFAULT_ENTRYPOINT = fileURLToPath(
  new URL("../../dist/index.js", import.meta.url),
);

export async function runProtocolProbeMatrix(
  options: ProtocolProbeOptions,
): Promise<ProtocolProbeEvidence[]> {
  const evidence: ProtocolProbeEvidence[] = [];
  for (const transport of TRANSPORTS) {
    for (const mode of MODES) {
      evidence.push(await runProtocolProbe({ ...options, mode, transport }));
    }
  }
  return evidence;
}

export function failedProtocolProbeMatrix(
  failureStage: ProbeFailureStage = "startup",
): ProtocolProbeEvidence[] {
  return TRANSPORTS.flatMap((transport) =>
    MODES.map((mode) => ({
      mode,
      protocolEra: "unknown" as const,
      protocolVersion: null,
      status: "failed" as const,
      transport,
      toolCount: 0,
      failureStage,
    })),
  );
}

export function sanitizeProtocolProbeEvidence(
  value: unknown,
): ProtocolProbeEvidence[] {
  if (!Array.isArray(value)) return failedProtocolProbeMatrix();
  const rows: ProtocolProbeEvidence[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) return failedProtocolProbeMatrix();
    const transport = candidate.transport;
    const mode = candidate.mode;
    if (
      (transport !== "stdio" && transport !== "http") ||
      (mode !== "legacy" && mode !== "modern")
    )
      return failedProtocolProbeMatrix();
    const expectedEra = mode === "legacy" ? "legacy" : "modern";
    const expectedVersion = mode === "legacy" ? "2025-11-25" : "2026-07-28";
    const knownVersion =
      candidate.protocolVersion === "2025-11-25" ||
      candidate.protocolVersion === "2026-07-28"
        ? candidate.protocolVersion
        : null;
    const failureStage = isFailureStage(candidate.failureStage)
      ? candidate.failureStage
      : undefined;
    const hasUnexpectedFields = Object.keys(candidate).some(
      (key) =>
        ![
          "mode",
          "protocolEra",
          "protocolVersion",
          "status",
          "transport",
          "toolCount",
          "failureStage",
        ].includes(key),
    );
    const validCount =
      Number.isInteger(candidate.toolCount) &&
      typeof candidate.toolCount === "number" &&
      candidate.toolCount >= 0 &&
      candidate.toolCount <= allTools.length;
    const isPassed =
      candidate.status === "passed" &&
      candidate.protocolEra === expectedEra &&
      knownVersion === expectedVersion &&
      candidate.toolCount === 1 &&
      validCount &&
      candidate.failureStage === undefined &&
      failureStage === undefined &&
      !hasUnexpectedFields;
    rows.push({
      mode,
      protocolEra:
        candidate.protocolEra === "legacy" || candidate.protocolEra === "modern"
          ? candidate.protocolEra
          : "unknown",
      protocolVersion: knownVersion,
      status: isPassed ? "passed" : "failed",
      transport,
      toolCount:
        validCount && typeof candidate.toolCount === "number"
          ? candidate.toolCount
          : 0,
      ...(!isPassed
        ? {
            failureStage:
              failureStage ??
              (hasUnexpectedFields || !validCount || candidate.toolCount !== 1
                ? "discovery"
                : "initialize"),
          }
        : {}),
    });
  }
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.transport}:${row.mode}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return rows.map((row) =>
    (counts.get(`${row.transport}:${row.mode}`) ?? 0) > 1
      ? { ...row, status: "failed", failureStage: "discovery" }
      : row,
  );
}

export async function runProtocolProbe(
  options: ProtocolProbeOptions & {
    mode: ProbeMode;
    transport: ProbeTransport;
  },
): Promise<ProtocolProbeEvidence> {
  const evidence: ProtocolProbeEvidence = {
    mode: options.mode,
    protocolEra: "unknown",
    protocolVersion: null,
    status: "failed",
    transport: options.transport,
    toolCount: 0,
    failureStage: "startup",
  };
  const timeoutMs = options.timeoutMs ?? 10_000;
  const entrypoint = resolve(options.entrypoint ?? DEFAULT_ENTRYPOINT);
  const cwd = resolve(options.cwd ?? process.cwd());
  let expectedVersion = options.expectedVersion;
  try {
    if (!expectedVersion) {
      const packageJson = JSON.parse(
        await readFile(resolve(dirname(entrypoint), "../package.json"), "utf8"),
      ) as { version?: unknown };
      if (typeof packageJson.version !== "string") return evidence;
      expectedVersion = packageJson.version;
    }
  } catch {
    return evidence;
  }

  let client: Client | undefined;
  let child: ChildProcess | undefined;
  let endpoint: URL | undefined;
  let bearer: string | undefined;
  let childExited: Promise<void> | undefined;
  let childExit:
    | { code: number | null; signal: NodeJS.Signals | null }
    | undefined;
  let childStartFailed = false;

  try {
    const serverEnvironment = {
      ...minimalEnvironment(),
      ...options.fixtureEnvironment,
      TRELLO_API_KEY: options.credentials.TRELLO_API_KEY,
      TRELLO_TOKEN: options.credentials.TRELLO_TOKEN,
      TRANSPORT: options.transport,
      LOG_LEVEL: options.transport === "http" ? "info" : "silent",
      TRELLO_ENABLED_TOOLS: PROBE_TOOL,
    };

    let transport: StdioClientTransport | StreamableHTTPClientTransport;
    if (options.transport === "stdio") {
      transport = new StdioClientTransport({
        command: process.execPath,
        args: [entrypoint],
        cwd,
        env: serverEnvironment,
        stderr: "pipe",
      });
      transport.stderr?.on("data", () => undefined);
    } else {
      const port = await reservePort();
      bearer = randomUUID();
      endpoint = new URL(`http://127.0.0.1:${port}/mcp`);
      const httpChild = spawn(process.execPath, [entrypoint], {
        cwd,
        env: {
          ...serverEnvironment,
          HOST: "127.0.0.1",
          PORT: String(port),
          MCP_AUTH_TOKEN: bearer,
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
      child = httpChild;
      child.on("error", () => {
        childStartFailed = true;
      });
      childExited = new Promise<void>((resolveExit) => {
        httpChild.once("close", (code, signal) => {
          childExit = { code, signal };
          resolveExit();
        });
      });
      await waitForReady(
        endpoint,
        httpChild,
        timeoutMs,
        () => childStartFailed,
      );
      transport = new StreamableHTTPClientTransport(endpoint, {
        requestInit: {
          headers: { authorization: `Bearer ${bearer}` },
        },
      });
    }

    client = new Client(
      { name: "trello-mcp-live-probe", version: "1.0.0" },
      { versionNegotiation: { mode: negotiationMode(options.mode) } },
    );
    evidence.failureStage = "initialize";
    await client.connect(transport, { timeout: timeoutMs });
    evidence.protocolEra = client.getProtocolEra() ?? "unknown";
    const negotiatedVersion = client.getNegotiatedProtocolVersion();
    evidence.protocolVersion =
      negotiatedVersion === "2025-11-25" || negotiatedVersion === "2026-07-28"
        ? negotiatedVersion
        : null;
    const expectedEra = options.mode === "legacy" ? "legacy" : "modern";
    const expectedProtocol =
      options.mode === "legacy" ? "2025-11-25" : "2026-07-28";
    if (
      evidence.protocolEra !== expectedEra ||
      evidence.protocolVersion !== expectedProtocol ||
      client.getServerVersion()?.name !== "trello-mcp" ||
      !client.getServerVersion()?.version ||
      !client.getServerCapabilities()?.tools
    ) {
      evidence.failureStage = "initialize";
      return evidence;
    }

    evidence.failureStage = "discovery";
    const definition = allTools.find(({ name }) => name === PROBE_TOOL);
    if (!definition) return evidence;
    const expected = expectedToolDefinitions([definition], expectedEra);
    const discovery = await withTimeout(
      inspectDiscovery(client, expected, expectedVersion),
      timeoutMs,
    );
    evidence.toolCount = discovery.tools.length;
    if (
      discovery.tools.length !== 1 ||
      discovery.tools[0]?.name !== PROBE_TOOL
    ) {
      return evidence;
    }
    if (options.mode === "modern") {
      const page = await withTimeout(client.listTools(), timeoutMs);
      if (page.ttlMs !== 0 || page.cacheScope !== "private") return evidence;
    }

    evidence.failureStage = "call";
    const result = await withTimeout(
      client.callTool({
        name: PROBE_TOOL,
        arguments: { boardId: options.boardId, field: PROBE_FIELD },
      }),
      timeoutMs,
    );
    if (result.isError === true || result.structuredContent === undefined)
      return evidence;
    const text = result.content.find(
      (content): content is { type: "text"; text: string } =>
        content.type === "text",
    )?.text;
    if (text === undefined) return evidence;
    const textValue = JSON.parse(text) as unknown;
    const structuredValue = unwrapLegacyProjection(
      result.structuredContent,
      expectedEra,
    );
    if (
      expectedEra === "legacy" &&
      structuredValue === result.structuredContent
    )
      return evidence;
    if (!sameJsonValue(structuredValue, textValue)) return evidence;
    if (!isOpenFieldValue(textValue)) return evidence;

    evidence.status = "passed";
    delete evidence.failureStage;
    return evidence;
  } catch {
    return evidence;
  } finally {
    if (client) {
      try {
        await withTimeout(client.close(), 1_500);
      } catch {
        evidence.status = "failed";
        evidence.failureStage = "shutdown";
      }
    }
    const processChild = child;
    if (
      processChild &&
      processChild.exitCode === null &&
      processChild.signalCode === null
    ) {
      processChild.kill("SIGTERM");
      const closed = childExited;
      const killTimer = setTimeout(() => processChild.kill("SIGKILL"), 1_000);
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<void>((resolveTimeout) => {
            timeout = setTimeout(resolveTimeout, 1_500);
          }),
        ]);
      } finally {
        clearTimeout(killTimer);
        if (timeout) clearTimeout(timeout);
      }
      if (
        (processChild.exitCode === null && processChild.signalCode === null) ||
        childExit?.code !== 0
      ) {
        evidence.status = "failed";
        evidence.failureStage = "shutdown";
      }
    }
    bearer = undefined;
  }
}

export function protocolProbeMatrixPassed(evidence: unknown): boolean {
  const rows = sanitizeProtocolProbeEvidence(evidence);
  return (
    rows.length === TRANSPORTS.length * MODES.length &&
    new Set(rows.map(({ transport, mode }) => `${transport}:${mode}`)).size ===
      TRANSPORTS.length * MODES.length &&
    TRANSPORTS.every((transport) =>
      MODES.every((mode) =>
        rows.some(
          (row) =>
            row.transport === transport &&
            row.mode === mode &&
            row.status === "passed" &&
            row.protocolEra === (mode === "legacy" ? "legacy" : "modern") &&
            row.protocolVersion ===
              (mode === "legacy" ? "2025-11-25" : "2026-07-28") &&
            row.toolCount === 1,
        ),
      ),
    )
  );
}

export function artifactProbePassed(
  evidence: unknown,
  syntheticRequests: number,
): boolean {
  return (
    syntheticRequests === PROBE_COUNT && protocolProbeMatrixPassed(evidence)
  );
}

export function formatProtocolProbeSummary(evidence: unknown): string {
  const rows = sanitizeProtocolProbeEvidence(evidence);
  if (rows.length === 0) return "not run by this caller";
  const passed = rows.filter(({ status }) => status === "passed").length;
  const summary = protocolProbeMatrixPassed(rows)
    ? "4/4 probes passed"
    : `matrix failed (${passed}/4 rows passed)`;
  const details = rows.map(
    ({ transport, mode, protocolEra, protocolVersion, status, failureStage }) =>
      `${transport}/${mode} ${protocolEra} ${protocolVersion ?? "unknown"} ${status}${failureStage ? ` (${failureStage})` : ""}`,
  );
  return `${summary} — ${details.join(", ")}`;
}

function negotiationMode(mode: ProbeMode): VersionNegotiationMode {
  return mode === "legacy" ? "legacy" : { pin: "2026-07-28" };
}

function minimalEnvironment(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
  };
}

async function reservePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("port reservation failed");
  }
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export async function waitForReady(
  endpoint: URL,
  child: ChildProcess,
  timeoutMs: number,
  startFailed: () => boolean,
  readyRequest: (url: URL) => Promise<Response> = (url) =>
    fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(500),
    }),
): Promise<void> {
  await waitForServerReadyRecord(child, timeoutMs, startFailed);
  if (startFailed() || child.exitCode !== null || child.signalCode !== null)
    throw new Error("server exited");
  const response = await readyRequest(new URL("/readyz", endpoint));
  if (response.status !== 200) throw new Error("server is not ready");
}

function waitForServerReadyRecord(
  child: ChildProcess,
  timeoutMs: number,
  startFailed: () => boolean,
): Promise<void> {
  const stderr = child.stderr;
  if (!stderr) return Promise.reject(new Error("server log unavailable"));
  return new Promise<void>((resolveReady, rejectReady) => {
    let partialLine = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      stderr.off("data", onData);
      child.off("close", onClose);
      child.off("error", onError);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveReady();
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectReady(new Error("server readiness signal missing"));
    };
    const onData = (chunk: Buffer) => {
      partialLine = `${partialLine}${chunk.toString("utf8")}`.slice(-8192);
      const lines = partialLine.split("\n");
      partialLine = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const record = JSON.parse(line) as Record<string, unknown>;
          const names = record.tools;
          if (
            record.event === "server_ready" &&
            record.server === "trello-mcp" &&
            record.transport === "http" &&
            record.tool_count === 1 &&
            Array.isArray(names) &&
            names.length === 1 &&
            names[0] === PROBE_TOOL
          ) {
            finish();
            return;
          }
        } catch {
          // Ignore all startup output except the exact structured readiness record.
        }
      }
    };
    const onClose = () => fail();
    const onError = () => fail();
    stderr.on("data", onData);
    child.once("close", onClose);
    child.once("error", onError);
    timer = setTimeout(fail, timeoutMs);
    if (startFailed() || child.exitCode !== null || child.signalCode !== null)
      fail();
  });
}

function unwrapLegacyProjection(value: unknown, era: "legacy" | "modern") {
  if (
    era === "legacy" &&
    isRecord(value) &&
    Object.keys(value).length === 1 &&
    Object.hasOwn(value, "result")
  )
    return value.result;
  return value;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isOpenFieldValue(value: unknown): boolean {
  if (typeof value === "boolean") return value === false;
  return isRecord(value) && value._value === false;
}

function isFailureStage(value: unknown): value is ProbeFailureStage {
  return (
    value === "startup" ||
    value === "initialize" ||
    value === "discovery" ||
    value === "call" ||
    value === "shutdown"
  );
}

async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("operation timed out")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
