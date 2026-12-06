import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger, createStartupLogger } from "../src/utils/logger.js";

describe("createLogger", () => {
  it.each(["runtime", "startup"])(
    "redacts credentials in %s records",
    async (kind) => {
      let output = "";
      const stream = new Writable({
        write(chunk, _encoding, callback) {
          output += chunk.toString();
          callback();
        },
      });
      const logger =
        kind === "startup"
          ? createStartupLogger("info", stream)
          : createLogger({ LOG_LEVEL: "info" }, stream);

      logger.info(
        {
          TRELLO_API_KEY: "shared-secret",
          TRELLO_TOKEN: "shared-secret",
          MCP_AUTH_TOKEN: "shared-secret",
          env: { MCP_AUTH_TOKEN: "shared-secret" },
          headers: { authorization: "Bearer shared-secret" },
          nested: { authorization: "Bearer shared-secret" },
          url: "https://api.trello.com/1/cards?key=shared-secret",
          requestUrl: "https://api.trello.com/1/cards?token=shared-secret",
          path: "/tokens/shared-secret",
          requestPath: "/tokens/shared-secret",
          query: { token: "shared-secret" },
          request: {
            headers: { Authorization: "Bearer shared-secret" },
            url: "https://api.trello.com/1/cards?key=shared-secret",
            path: "/tokens/shared-secret",
            query: { token: "shared-secret" },
          },
        },
        "redaction check",
      );

      await new Promise((resolve) => setImmediate(resolve));

      expect(output).toContain("redaction check");
      expect(output).not.toContain("shared-secret");
      expect(output).not.toContain("Bearer shared-secret");
    },
  );

  it("filters startup levels and writes one level and timestamp per record", () => {
    let output = "";
    const logger = createStartupLogger("warn", {
      write: (line) => {
        output += line;
      },
    });
    logger.info({ event: "server_ready" });
    expect(output).toBe("");
    logger.warn({ event: "server_ready" });
    expect(output.match(/"level":/g)).toHaveLength(1);
    expect(output.match(/"timestamp":/g)).toHaveLength(1);
    expect(JSON.parse(output)).toEqual({
      level: "warn",
      timestamp: expect.any(String),
      event: "server_ready",
    });
  });
});
