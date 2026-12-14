/** Token-efficient JSON serializer for MCP tool responses (omits internal/empty fields). */

export function compactJson(value: unknown): string {
  const cleaned = stripEmpty(value);
  return JSON.stringify(cleaned);
}

function stripEmpty(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const items = value.map(stripEmpty).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "exit_code") continue;
      const next = stripEmpty(v);
      if (next !== undefined) out[k] = next;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (typeof value === "string" && value === "") return undefined;
  return value;
}
