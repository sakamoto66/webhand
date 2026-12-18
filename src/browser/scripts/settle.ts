/** Waits until the document has loaded and the DOM has stayed quiet before observing. */

const SETTLE_QUIET_MS = 150;
/** Tests of the fixtures shorten the quiet time (WIZ_BROWSER_SETTLE_QUIET_MS) to run faster; people never set it. */
const settleQuietMs = () => Number(process.env.WIZ_BROWSER_SETTLE_QUIET_MS) || SETTLE_QUIET_MS;
export const SETTLE_CAP_MS = 2000;
export const SETTLE_ACTIVE_CAP_MS = 5000;

export interface SettleOptions {
  capMs?: number;
  activeCapMs?: number;
}

export const settleScript = (options: SettleOptions = {}) => {
  const capMs = Math.max(0, options.capMs ?? SETTLE_CAP_MS);
  const activeCapMs = Math.max(capMs, options.activeCapMs ?? SETTLE_ACTIVE_CAP_MS);
  const quietMs = settleQuietMs();
  return `new Promise(resolve => {
  const LOADING_SELECTOR = '[aria-busy="true"], [role="progressbar"]:not([aria-valuenow])';
  const isShown = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const style = getComputedStyle(cur);
      if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return false;
    }
    return true;
  };
  const isLoading = () => {
    for (const el of document.querySelectorAll(LOADING_SELECTOR)) {
      if (isShown(el)) return true;
    }
    return false;
  };
  const start = performance.now();
  let last = start;
  let seenLoading = false;
  const observer = new MutationObserver(() => { last = performance.now(); });
  observer.observe(document, {subtree: true, childList: true, attributes: true, characterData: true});
  const check = () => {
    const now = performance.now();
    const loading = isLoading();
    if (loading) seenLoading = true;
    const cap = seenLoading ? ${activeCapMs} : ${capMs};
    if (now - start >= cap ||
        (document.readyState === 'complete' && !loading && now - last >= ${quietMs})) {
      observer.disconnect();
      resolve();
    } else setTimeout(check, 25);
  };
  check();
})`;
};
