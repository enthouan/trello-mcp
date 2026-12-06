import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { allTools } from "../src/trello/tools.js";

const baseEnv = {
  TRELLO_API_KEY: "key",
  TRELLO_TOKEN: "token",
};

describe("loadConfig", () => {
  describe("tool selection", () => {
    it("trims and deduplicates exact names and preserves inventory order", () => {
      const env = {
        ...baseEnv,
        TRELLO_ENABLED_TOOLS: " card_get, board_lists,card_get , list_cards ",
        TRELLO_DISABLED_TOOLS: " list_cards,list_cards ",
      };
      const { tools } = loadConfig(env);
      expect(tools.map(({ name }) => name)).toEqual([
        "board_lists",
        "card_get",
      ]);
      for (const tool of tools) {
        expect(tool).toBe(allTools.find(({ name }) => name === tool.name));
      }
      expect(loadConfig(baseEnv).tools).toEqual(allTools);
    });

    it.each(["TRELLO_ENABLED_TOOLS", "TRELLO_DISABLED_TOOLS"])(
      "rejects every invalid entry in %s without echoing untrusted values",
      (setting) => {
        for (const [value, diagnostic] of [
          ["", "Entry 1 is blank"],
          ["  ", "Entry 1 is blank"],
          [",card_get", "Entry 1 is blank"],
          ["card_get,", "Entry 2 is blank"],
          ["card_get,,board_lists", "Entry 2 is blank"],
          ["card_get,  ,board_lists", "Entry 2 is blank"],
          ["Card_Get", "Entry 1 is unknown"],
          ["trello_card_get", "Entry 1 is unknown"],
          ["card_*", "Entry 1 is unknown"],
          ["card_get board_lists", "Entry 1 is unknown"],
          ["card_get,?token=synthetic-secret", "Entry 2 is unknown"],
        ] as const) {
          const parse = () => loadConfig({ ...baseEnv, [setting]: value });
          expect(parse).toThrow(setting);
          expect(parse).toThrow(diagnostic);
          expect(parse).not.toThrow(/synthetic-secret/);
        }
      },
    );

    it("validates both lists before applying either selector", () => {
      const parse = () =>
        loadConfig({
          ...baseEnv,
          TRELLO_ENABLED_TOOLS: "card_get,unknown",
          TRELLO_DISABLED_TOOLS: "unknown",
        });
      expect(parse).toThrow("TRELLO_ENABLED_TOOLS");
      expect(parse).toThrow("TRELLO_DISABLED_TOOLS");
      expect(() =>
        loadConfig({
          ...baseEnv,
          TRELLO_ENABLED_TOOLS: "card_get",
          TRELLO_DISABLED_TOOLS: "board_lists,unknown",
        }),
      ).toThrow("TRELLO_DISABLED_TOOLS");
    });

    it.each([
      { TRELLO_ENABLED_TOOLS: "card_get", TRELLO_DISABLED_TOOLS: "card_get" },
      { TRELLO_DISABLED_TOOLS: allTools.map(({ name }) => name).join(",") },
    ])(
      "accepts an empty effective catalog with valid credentials",
      (selectors) => {
        expect(loadConfig({ ...baseEnv, ...selectors }).tools).toEqual([]);
        expect(() => loadConfig(selectors)).toThrow("TRELLO_TOKEN");
      },
    );
  });

  it("defaults HTTP to loopback with the exposure override disabled", () => {
    expect(loadConfig(baseEnv)).toMatchObject({
      TRANSPORT: "http",
      HOST: "127.0.0.1",
      MCP_ALLOWED_ORIGINS: [],
      ALLOW_UNAUTHENTICATED_EXPOSURE: false,
    });
  });

  it.each([
    ["localhost", "localhost"],
    ["127.7.8.9", "127.7.8.9"],
    ["::1", "::1"],
    ["[::1]", "::1"],
    ["0:0:0:0:0:0:0:1", "::1"],
  ])("permits a tokenless loopback bind on %s", (host, expectedHost) => {
    expect(loadConfig({ ...baseEnv, HOST: host }).HOST).toBe(expectedHost);
  });

  it.each([
    "0.0.0.0",
    "::",
    "[::]",
    "192.0.2.1",
    "127.0.0.1.example",
    "127.0.0.999",
  ])("requires a nonempty token for HTTP on %s", (host) => {
    expect(() =>
      loadConfig({ ...baseEnv, HOST: host, MCP_AUTH_TOKEN: "  " }),
    ).toThrow(
      /MCP_AUTH_TOKEN.*HOST=127\.0\.0\.1.*ALLOW_UNAUTHENTICATED_EXPOSURE=true/,
    );
    expect(
      loadConfig({ ...baseEnv, HOST: host, MCP_AUTH_TOKEN: "test-secret" })
        .MCP_AUTH_TOKEN,
    ).toBe("test-secret");
  });

  it("allows an explicit tokenless exposure override", () => {
    expect(
      loadConfig({
        ...baseEnv,
        HOST: "::",
        ALLOW_UNAUTHENTICATED_EXPOSURE: "true",
      }),
    ).toMatchObject({ HOST: "::", ALLOW_UNAUTHENTICATED_EXPOSURE: true });
    for (const flag of ["false", "yes", "1"]) {
      expect(() =>
        loadConfig({
          ...baseEnv,
          HOST: "::",
          ALLOW_UNAUTHENTICATED_EXPOSURE: flag,
        }),
      ).toThrow();
    }
  });

  it("exempts stdio from the HTTP exposure guard", () => {
    expect(
      loadConfig({ ...baseEnv, HOST: "0.0.0.0", TRANSPORT: "stdio" }).TRANSPORT,
    ).toBe("stdio");
  });

  it("parses comma-separated browser origins", () => {
    expect(
      loadConfig({
        ...baseEnv,
        MCP_ALLOWED_ORIGINS:
          " https://app.example , ,http://second.example:8080, chrome-extension://abcdefghijklmnopabcdefghijklmnop ",
      }).MCP_ALLOWED_ORIGINS,
    ).toEqual([
      "https://app.example",
      "http://second.example:8080",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
    ]);
  });

  it.each([
    "null",
    "*",
    "https://*.example",
    "https://app.example/page",
    "https://user@app.example",
    "chrome-extension://*/",
    "chrome-extension://user@extension",
    "chrome-extension://extension/page",
    "file:///tmp",
  ])("rejects invalid configured origin %s", (origin) => {
    expect(() =>
      loadConfig({ ...baseEnv, MCP_ALLOWED_ORIGINS: origin }),
    ).toThrow(/exact browser origin/);
  });

  it("loads default rate-limit and retry settings", () => {
    expect(loadConfig(baseEnv)).toEqual(
      expect.objectContaining({
        TRELLO_RATE_LIMIT_CAPACITY: 100,
        TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS: 10_000,
        TRELLO_RETRY_MAX_ATTEMPTS: 3,
        TRELLO_RETRY_BASE_DELAY_MS: 100,
        TRELLO_RETRY_MAX_DELAY_MS: 2_000,
      }),
    );
  });

  it("loads custom rate-limit and retry settings", () => {
    expect(
      loadConfig({
        ...baseEnv,
        TRELLO_RATE_LIMIT_CAPACITY: "25",
        TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS: "5000",
        TRELLO_RETRY_MAX_ATTEMPTS: "5",
        TRELLO_RETRY_BASE_DELAY_MS: "250",
        TRELLO_RETRY_MAX_DELAY_MS: "5000",
      }),
    ).toEqual(
      expect.objectContaining({
        TRELLO_RATE_LIMIT_CAPACITY: 25,
        TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS: 5_000,
        TRELLO_RETRY_MAX_ATTEMPTS: 5,
        TRELLO_RETRY_BASE_DELAY_MS: 250,
        TRELLO_RETRY_MAX_DELAY_MS: 5_000,
      }),
    );
  });

  it("treats empty rate-limit and retry settings as defaults", () => {
    expect(
      loadConfig({
        ...baseEnv,
        TRELLO_RATE_LIMIT_CAPACITY: "  ",
        TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS: "",
        TRELLO_RETRY_MAX_ATTEMPTS: "  ",
        TRELLO_RETRY_BASE_DELAY_MS: "",
        TRELLO_RETRY_MAX_DELAY_MS: "  ",
      }),
    ).toEqual(
      expect.objectContaining({
        TRELLO_RATE_LIMIT_CAPACITY: 100,
        TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS: 10_000,
        TRELLO_RETRY_MAX_ATTEMPTS: 3,
        TRELLO_RETRY_BASE_DELAY_MS: 100,
        TRELLO_RETRY_MAX_DELAY_MS: 2_000,
      }),
    );
  });

  it.each([
    "TRELLO_RATE_LIMIT_CAPACITY",
    "TRELLO_RATE_LIMIT_REFILL_INTERVAL_MS",
    "TRELLO_RETRY_MAX_ATTEMPTS",
    "TRELLO_RETRY_BASE_DELAY_MS",
    "TRELLO_RETRY_MAX_DELAY_MS",
  ] as const)("rejects invalid %s values", (name) => {
    for (const value of ["0", "-1", "1.5", "not-a-number"]) {
      expect(() =>
        loadConfig({
          ...baseEnv,
          [name]: value,
        }),
      ).toThrow();
    }
  });

  it("still requires Trello credentials", () => {
    expect(() => loadConfig({ TRELLO_TOKEN: "token" })).toThrow();
    expect(() => loadConfig({ TRELLO_API_KEY: "key" })).toThrow();
  });

  it("loads the optional HTTP MCP auth token when provided", () => {
    expect(
      loadConfig({
        ...baseEnv,
        MCP_AUTH_TOKEN: "shared-secret",
      }),
    ).toEqual(
      expect.objectContaining({
        MCP_AUTH_TOKEN: "shared-secret",
      }),
    );
  });

  it("treats an empty HTTP MCP auth token as disabled", () => {
    expect(
      loadConfig({
        ...baseEnv,
        MCP_AUTH_TOKEN: "   ",
      }).MCP_AUTH_TOKEN,
    ).toBeUndefined();
  });

  it("loads the optional attachment upload root when provided", () => {
    expect(
      loadConfig({
        ...baseEnv,
        TRELLO_ATTACHMENT_UPLOAD_ROOT: "/srv/trello-uploads",
      }),
    ).toEqual(
      expect.objectContaining({
        TRELLO_ATTACHMENT_UPLOAD_ROOT: "/srv/trello-uploads",
      }),
    );
  });

  it("treats an empty attachment upload root as disabled", () => {
    expect(
      loadConfig({
        ...baseEnv,
        TRELLO_ATTACHMENT_UPLOAD_ROOT: "   ",
      }).TRELLO_ATTACHMENT_UPLOAD_ROOT,
    ).toBeUndefined();
  });

  it("rejects relative attachment upload roots", () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        TRELLO_ATTACHMENT_UPLOAD_ROOT: "uploads",
      }),
    ).toThrow();
  });
});
