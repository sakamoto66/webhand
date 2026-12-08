import type { Action } from "../core/types.ts";

/** Re-reads the live state of a scroll target by its host-generated node ID. */
export function scrollStateExpression(node: number): string {
  return `(() => {
    const c = window.__browserLab;
    const element = c?.nodes.get(${node});
    return c?.scrollState && element ? c.scrollState(element) : null;
  })()`;
}

/** Revalidates and scrolls in the same page evaluation so a stale target is never acted on. */
export function scrollElementExpression(action: Action): string {
  return `(() => {
    const c = window.__browserLab;
    const element = c?.nodes.get(${JSON.stringify(action.node)});
    if (!c?.scrollState || !element) return "stale";
    const current = c.scrollState(element);
    if (!current || JSON.stringify(current) !== JSON.stringify(${JSON.stringify(action.target_state)})) {
      return "stale";
    }
    const delta = ${JSON.stringify(action.delta)};
    if (
      !Number.isFinite(delta) ||
      Math.abs(delta) !== 560 ||
      (delta < 0 && current.scrollTop <= 0) ||
      (delta > 0 && current.scrollTop + current.clientHeight >= current.scrollHeight - 1)
    ) {
      return "stale";
    }
    element.scrollBy({ top: delta, left: 0, behavior: "instant" });
    return true;
  })()`;
}
