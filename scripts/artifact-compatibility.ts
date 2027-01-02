import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  artifactProbePassed,
  formatProtocolProbeSummary,
  protocolProbeMatrixPassed,
  runProtocolProbeMatrix,
} from "./lib/protocol-probe.js";

async function main() {
  const [option, suppliedDirectory, ...extra] = process.argv.slice(2);
  if (option !== "--package-dir" || !suppliedDirectory || extra.length > 0) {
    process.stderr.write(
      "Usage: pnpm compat:artifact --package-dir <installed-package-root>\n",
    );
    process.exitCode = 2;
    return;
  }

  const packageRoot = resolve(suppliedDirectory);
  const entrypoint = join(packageRoot, "dist/index.js");
  if (
    !existsSync(entrypoint) ||
    !existsSync(join(packageRoot, "package.json"))
  ) {
    process.stderr.write("The supplied package directory is incomplete.\n");
    process.exitCode = 2;
    return;
  }

  const tempDirectory = mkdtempSync(
    join(tmpdir(), "trello-mcp-artifact-probe-"),
  );
  const fetchCountPath = join(tempDirectory, "fetch-count");
  writeFileSync(fetchCountPath, "");
  const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const fixturePath = join(workspaceRoot, "tests/fixtures/transport-fetch.mjs");
  try {
    const evidence = await runProtocolProbeMatrix({
      boardId: "board1",
      credentials: {
        TRELLO_API_KEY: "synthetic-artifact-api-key",
        TRELLO_TOKEN: "synthetic-artifact-token",
      },
      entrypoint,
      cwd: packageRoot,
      fixtureEnvironment: {
        FIXTURE_FETCH_COUNT: fetchCountPath,
        NODE_OPTIONS: `--import=${pathToFileURL(fixturePath).href}`,
      },
    });
    const requests = readFileSync(fetchCountPath, "utf8").length;
    const passed = artifactProbePassed(evidence, requests);
    process.stdout.write(
      passed
        ? `${formatProtocolProbeSummary(evidence)}\n`
        : protocolProbeMatrixPassed(evidence)
          ? "matrix failed (synthetic request count mismatch)\n"
          : `${formatProtocolProbeSummary(evidence)}\n`,
    );
    if (!passed) process.exitCode = 1;
  } catch {
    process.stderr.write("Artifact compatibility probe failed.\n");
    process.exitCode = 1;
  } finally {
    rmSync(tempDirectory, { recursive: true, force: true });
  }
}

await main();
