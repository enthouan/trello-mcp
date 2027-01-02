import type { ChildProcess } from "node:child_process";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  artifactProbePassed,
  protocolProbeMatrixPassed,
  runProtocolProbeMatrix,
  waitForReady,
} from "../scripts/lib/protocol-probe.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("transport-backed protocol probes", () => {
  it("requires this child’s structured readiness signal before checking HTTP readiness", async () => {
    const child = Object.assign(new EventEmitter(), {
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
    }) as unknown as ChildProcess;
    let readinessRequests = 0;
    const waiting = waitForReady(
      new URL("http://127.0.0.1:3000/mcp"),
      child,
      1000,
      () => false,
      async () => {
        readinessRequests++;
        return new Response(null, { status: 200 });
      },
    );
    child.emit("close", 0, null);
    await expect(waiting).rejects.toThrow("server readiness signal missing");
    expect(readinessRequests).toBe(0);
  });

  it("uses explicit legacy and pinned modern clients over stdio and HTTP with a synthetic Trello response", async () => {
    const directory = mkdtempSync(join(tmpdir(), "trello-mcp-probe-"));
    directories.push(directory);
    const callsPath = join(directory, "calls");
    writeFileSync(callsPath, "");

    const evidence = await runProtocolProbeMatrix({
      boardId: "board1",
      credentials: {
        TRELLO_API_KEY: "probe-fixture-api-key",
        TRELLO_TOKEN: "probe-fixture-token",
      },
      fixtureEnvironment: {
        FIXTURE_FETCH_COUNT: callsPath,
        NODE_OPTIONS: `--import=${pathToFileURL(resolve("tests/fixtures/transport-fetch.mjs")).href}`,
      },
    });

    expect(protocolProbeMatrixPassed(evidence), JSON.stringify(evidence)).toBe(
      true,
    );
    expect(evidence).toEqual([
      {
        mode: "legacy",
        protocolEra: "legacy",
        protocolVersion: "2025-11-25",
        status: "passed",
        transport: "stdio",
        toolCount: 1,
      },
      {
        mode: "modern",
        protocolEra: "modern",
        protocolVersion: "2026-07-28",
        status: "passed",
        transport: "stdio",
        toolCount: 1,
      },
      {
        mode: "legacy",
        protocolEra: "legacy",
        protocolVersion: "2025-11-25",
        status: "passed",
        transport: "http",
        toolCount: 1,
      },
      {
        mode: "modern",
        protocolEra: "modern",
        protocolVersion: "2026-07-28",
        status: "passed",
        transport: "http",
        toolCount: 1,
      },
    ]);
    expect(readFileSync(callsPath, "utf8")).toHaveLength(4);
    expect(artifactProbePassed(evidence, 4)).toBe(true);
    expect(artifactProbePassed(evidence, 0)).toBe(false);
    expect(artifactProbePassed(evidence, 2)).toBe(false);
    expect(artifactProbePassed(evidence, 5)).toBe(false);
  }, 60_000);

  it("fails each transport probe when the verified board becomes closed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "trello-mcp-probe-closed-"));
    directories.push(directory);
    const callsPath = join(directory, "calls");
    writeFileSync(callsPath, "");
    const evidence = await runProtocolProbeMatrix({
      boardId: "board1",
      credentials: {
        TRELLO_API_KEY: "probe-fixture-api-key",
        TRELLO_TOKEN: "probe-fixture-token",
      },
      fixtureEnvironment: {
        FIXTURE_BOARD_CLOSED: "true",
        FIXTURE_FETCH_COUNT: callsPath,
        NODE_OPTIONS: `--import=${pathToFileURL(resolve("tests/fixtures/transport-fetch.mjs")).href}`,
      },
    });
    expect(protocolProbeMatrixPassed(evidence)).toBe(false);
    expect(evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          failureStage: "call",
          transport: "stdio",
        }),
        expect.objectContaining({
          status: "failed",
          failureStage: "call",
          transport: "http",
        }),
      ]),
    );
    expect(readFileSync(callsPath, "utf8")).toHaveLength(4);
  }, 60_000);

  it("runs the packaged artifact probe from a package path containing spaces", () => {
    const harnessRoot = mkdtempSync(
      join(tmpdir(), "trello mcp artifact harness with spaces "),
    );
    directories.push(harnessRoot);
    const scriptsRoot = join(harnessRoot, "scripts");
    const fixturesRoot = join(harnessRoot, "tests", "fixtures");
    const packageRoot = join(harnessRoot, "installed package");
    mkdirSync(scriptsRoot, { recursive: true });
    mkdirSync(join(harnessRoot, "tests"), { recursive: true });
    mkdirSync(packageRoot);
    copyFileSync("package.json", join(harnessRoot, "package.json"));
    copyFileSync(
      "scripts/artifact-compatibility.ts",
      join(scriptsRoot, "artifact-compatibility.ts"),
    );
    symlinkSync(resolve("scripts/lib"), join(scriptsRoot, "lib"), "dir");
    symlinkSync(resolve("tests/fixtures"), fixturesRoot, "dir");
    copyFileSync("package.json", join(packageRoot, "package.json"));
    symlinkSync(resolve("dist"), join(packageRoot, "dist"), "dir");
    symlinkSync(
      resolve("node_modules"),
      join(packageRoot, "node_modules"),
      "dir",
    );

    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        join(scriptsRoot, "artifact-compatibility.ts"),
        "--package-dir",
        packageRoot,
      ],
      { cwd: process.cwd(), encoding: "utf8", timeout: 60_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("4/4 probes passed");
    expect(result.stdout).not.toContain("synthetic-artifact-token");
    expect(result.stderr).toBe("");
  }, 60_000);
});
