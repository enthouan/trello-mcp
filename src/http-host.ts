import { isIPv4, isIPv6, SocketAddress } from "node:net";

export const DEFAULT_HTTP_HOST = "127.0.0.1";

export function normalizeHttpHost(value: string): string {
  const host = value.trim();
  const address =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!isIPv6(address)) return host;
  if (address.includes("%")) return address; // Preserve the interface for scoped IPv6.
  return new SocketAddress({ address, family: "ipv6" }).address;
}

export function isLoopbackHost(host: string): boolean {
  return (
    host.toLowerCase() === "localhost" ||
    host === "::1" ||
    (isIPv4(host) && host.startsWith("127."))
  );
}

/** Browser Origin headers contain a serialized origin (scheme, host and optional port). */
export function parseHttpOrigin(value: string): URL | undefined {
  const url = URL.parse(value);
  if (!url?.host || url.hostname.includes("*")) return undefined;
  // Node's URL.origin is "null" for browser-specific schemes such as chrome-extension.
  return `${url.protocol}//${url.host}` === value ? url : undefined;
}

export function isAllowedHttpOrigin(
  value: string,
  allowedOrigins: string[],
): boolean {
  const url = parseHttpOrigin(value);
  if (!url) return false;
  if (allowedOrigins.includes(value)) return true;
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    isLoopbackHost(normalizeHttpHost(url.hostname))
  );
}

export function isValidAllowedHttpHostname(value: string): boolean {
  if (!value || value.includes("*") || /[\s/?#@\\,%]/.test(value)) {
    return false;
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const address = value.slice(1, -1);
    return (
      isIPv6(address) && normalizeHttpHost(address) === address.toLowerCase()
    );
  }
  if (isIPv6(value)) return false;
  if (isIPv4(value)) return true;
  const parsed = URL.parse(`http://${value}`);
  if (
    !parsed ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.pathname !== "/" ||
    parsed.hostname.toLowerCase() !== value.toLowerCase() ||
    /^\d+$/.test(value)
  ) {
    return false;
  }
  return (
    value.length <= 253 &&
    /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(
      value,
    )
  );
}

export function hostAuthorityHostname(
  value: string | undefined,
): string | undefined {
  if (!value || /[\s,/@\\?#%]/.test(value)) return undefined;
  const match = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(
    value,
  );
  if (!match) return undefined;
  const hostname = match[1];
  const portText = match[2];
  if (!hostname) return undefined;
  if (portText !== undefined) {
    const port = Number(portText);
    if (port < 1 || port > 65_535) return undefined;
  }

  if (hostname.startsWith("[")) {
    const address = hostname.slice(1, -1);
    if (
      !isIPv6(address) ||
      `[${normalizeHttpHost(address)}]` !== hostname.toLowerCase()
    ) {
      return undefined;
    }
  } else {
    const parsed = URL.parse(`http://${hostname}`);
    if (
      !parsed ||
      parsed.hostname.toLowerCase() !== hostname.toLowerCase() ||
      (isIPv4(hostname) && parsed.hostname !== hostname) ||
      /^\d+$/.test(hostname)
    ) {
      return undefined;
    }
  }
  return hostname.toLowerCase();
}

export function allowedHttpHostnames(
  bindHost: string,
  configured: string[] = [],
): string[] {
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  const normalizedBind = normalizeHttpHost(bindHost);
  if (normalizedBind !== "0.0.0.0" && normalizedBind !== "::") {
    hosts.add(isIPv6(normalizedBind) ? `[${normalizedBind}]` : normalizedBind);
  }
  for (const hostname of configured) hosts.add(hostname);
  return [...hosts];
}
