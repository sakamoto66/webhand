/** Inspects the DOM element at viewport coordinates (x, y) to enforce read-only guards on visual box clicks. */

export interface PointInfo {
  tag: string;
  role: string;
  label: string;
  change: "form" | "control" | null;
}

export async function inspectPoint(
  evaluate: (expression: string) => Promise<unknown>,
  x: number,
  y: number,
): Promise<PointInfo | null> {
  const expr = `(() => {
    const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
    if (!el) return null;
    const tag = (el.tagName || "").toLowerCase();
    const role = (el.getAttribute && el.getAttribute("role")) || "";
    const label = ((el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"))) || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80);
    const form = el.closest && el.closest("form");
    const method = form ? String(form.getAttribute("method") || "get").toLowerCase() : "";
    const type = String(el.getAttribute && el.getAttribute("type") || "").toLowerCase();
    let change = null;
    if (form && method !== "get" && (tag === "button" || (tag === "input" && (type === "submit" || type === "image")))) {
      change = "form";
    } else if (!form && (tag === "button" || role === "button")) {
      change = "control";
    }
    return { tag, role, label, change };
  })()`;
  return (await evaluate(expr)) as PointInfo | null;
}
