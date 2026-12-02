import { get } from "node:http";
import { pathToFileURL } from "node:url";
import { TransportConfigSchema } from "./transport-config.js";

export async function checkContainerHealth(
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const parsed = TransportConfigSchema.safeParse(env);
  if (!parsed.success) return false;
  const { TRANSPORT, HOST, PORT } = parsed.data;
  if (TRANSPORT === "stdio") return true;

  // A wildcard listens on loopback in the same address family. Pass IPv6
  // literals directly to Node, including scoped addresses such as fe80::1%eth0.
  const host = HOST === "0.0.0.0" ? "127.0.0.1" : HOST === "::" ? "::1" : HOST;
  return new Promise((resolve) => {
    get({ host, port: PORT, path: "/healthz", agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    }).on("error", () => resolve(false));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = (await checkContainerHealth()) ? 0 : 1;
}
