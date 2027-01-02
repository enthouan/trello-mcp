import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  type JSONRPCMessage,
  ProtocolErrorCode,
  ReadBuffer,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type Transport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/client/stdio";
import { expect, onTestFinished, vi } from "vitest";
import {
  discoveryWriter,
  isMethodNotFoundResponse,
} from "../../scripts/lib/mcp-discovery.js";

export const args = [
  "--import",
  "./tests/fixtures/transport-fetch.mjs",
  "dist/index.js",
];
export const credentials = {
  TRELLO_API_KEY: "fixture-key",
  TRELLO_TOKEN: "fixture-token",
};
export const bearer = "fixture-http-token";
export const origin = "https://console.example";

if (!existsSync("dist/index.js")) {
  throw new Error(
    "Build the compiled transport fixture with corepack pnpm build before running tests.",
  );
}

export async function reservePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => server[Symbol.asyncDispose]());
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP port");
  return String(address.port);
}

function stdioTransport(child: ChildProcessWithoutNullStreams): Transport {
  const buffer = new ReadBuffer();
  const transport: Transport = {
    start: async () => {
      child.stdout.on("data", (chunk: Buffer) => {
        try {
          buffer.append(chunk);
          for (
            let message = buffer.readMessage();
            message;
            message = buffer.readMessage()
          ) {
            transport.onmessage?.(message);
          }
        } catch (error) {
          transport.onerror?.(error as Error);
        }
      });
      child.once("close", () => transport.onclose?.());
    },
    send: discoveryWriter(child.stdin, (error) => transport.onerror?.(error)),
    close: async () => {
      child.stdin.end();
    },
  };
  return transport;
}

export async function launchServer(
  mode: "stdio" | "http",
  env: Record<string, string> = {},
) {
  // Holding the IPv4 port while serving on IPv6 also verifies the configured bind.
  const port = mode === "http" ? await reservePort() : undefined;
  const endpoint = port ? new URL(`http://[::1]:${port}/mcp`) : undefined;
  const dir = mkdtempSync(join(tmpdir(), "trello-mcp-transport-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const counter = join(dir, "calls");
  writeFileSync(counter, "");
  const calls = () => statSync(counter).size;
  const child = spawn(process.execPath, args, {
    env: {
      ...credentials,
      TRANSPORT: mode,
      FIXTURE_FETCH_COUNT: counter,
      ...(port && {
        HOST: "::1",
        PORT: port,
        MCP_AUTH_TOKEN: bearer,
        MCP_ALLOWED_ORIGINS: origin,
      }),
      ...env,
    },
    stdio: "pipe",
  });
  const closed = once(child, "close");
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const closeSessions: (() => Promise<void>)[] = [];
  const errors: Error[] = [];
  async function stop() {
    try {
      await Promise.all(closeSessions.splice(0).map((close) => close()));
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
      try {
        await closed;
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  async function signal(signal: NodeJS.Signals) {
    if (child.exitCode === null && child.signalCode === null)
      child.kill(signal);
    const [code, childSignal] = await closed;
    // The process has already closed its transports. Do not send session
    // termination requests to the now-dead server during fixture cleanup.
    closeSessions.splice(0);
    return { code, signal: childSignal };
  }
  onTestFinished(async () => {
    await stop();
    expect(errors).toEqual([]);
    for (const secret of [...Object.values(credentials), bearer]) {
      expect(Buffer.concat([...stdout, ...stderr]).toString()).not.toContain(
        secret,
      );
    }
  });

  async function connect(versionMode: VersionNegotiationMode = "legacy") {
    if (endpoint) {
      await vi.waitFor(
        async () => {
          expect((await fetch(new URL("/readyz", endpoint))).status).toBe(200);
        },
        { timeout: 10000 },
      );
    }
    const http =
      endpoint &&
      new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers: { authorization: `Bearer ${bearer}`, origin } },
      });
    const wire: Transport =
      http ??
      (versionMode === "auto"
        ? new StdioClientTransport({
            command: process.execPath,
            args,
            cwd: process.cwd(),
            env: {
              ...getDefaultEnvironment(),
              ...credentials,
              TRANSPORT: "stdio",
              FIXTURE_FETCH_COUNT: counter,
              ...env,
            },
            stderr: "pipe",
          })
        : stdioTransport(child));
    if (wire instanceof StdioClientTransport) {
      wire.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    }
    // The SDK decodes SSE or newline-delimited stdio before handing these
    // envelopes to Client. Record them before it converts errors to exceptions.
    const received: JSONRPCMessage[] = [];
    wire.onmessage = (frame: JSONRPCMessage) => received.push(frame);
    const send = vi.spyOn(wire, "send");
    const client = new Client(
      { name: "transport-test", version: "1.0.0" },
      { versionNegotiation: { mode: versionMode } },
    );
    closeSessions.push(async () => {
      try {
        if (http?.sessionId) await http.terminateSession();
      } finally {
        await client.close();
      }
    });
    client.onerror = (error) => {
      if (
        error instanceof SdkHttpError &&
        error.data.status === 404 &&
        isMethodNotFoundResponse(error.data.text)
      )
        return;
      errors.push(error);
    };
    await client.connect(wire, { timeout: 10000 });

    async function expectExcluded(
      name: string,
      args: Record<string, string> = {},
    ) {
      const before = calls();
      const call = { name, arguments: args };
      await expect(client.callTool(call)).rejects.toMatchObject({
        code: ProtocolErrorCode.InvalidParams,
      });
      const request = send.mock.lastCall?.[0];
      expect(request).toMatchObject({ method: "tools/call", params: call });
      if (!request || !("id" in request))
        throw new Error("Missing tools/call request ID");
      expect(received.at(-1)).toEqual({
        jsonrpc: "2.0",
        id: request.id,
        error: { code: -32602, message: "Tool not found" },
      });
      expect(calls()).toBe(before);
    }
    return { client, http, expectExcluded };
  }
  return {
    calls,
    connect,
    endpoint,
    signal,
    stop,
    stdout: () => Buffer.concat(stdout).toString(),
    stderr: () => Buffer.concat(stderr).toString(),
  };
}
