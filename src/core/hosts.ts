/** A host with no meaning outside this machine or network: loopback, private ranges, link-local, `.localhost`. */
export function isLocalHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost") || name === "::1") return true;
  const parts = name.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a = 0, b = 0] = parts;
  return (
    a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
  );
}

/**
 * Whether a request may go out. A host matches itself and its subdomains; a port in the rule must match. Pages
 * without a network host (about:blank, data:, blob:) are not a way out.
 */
export function hostAllowed(url: string, allow: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return ["about:", "data:", "blob:"].includes(parsed.protocol);
  return allow.some((rule) => {
    const [name, port] = rule.split(":");
    if (port && parsed.port !== port) return false;
    return parsed.hostname === name || parsed.hostname.endsWith(`.${name}`);
  });
}
