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
