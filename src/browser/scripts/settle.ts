/** Waits until the document has loaded and the DOM has stayed quiet before observing. */

const SETTLE_QUIET_MS = 150;
/** Tests of the fixtures shorten the quiet time (WEBHAND_SETTLE_QUIET_MS) to run faster; people never set it. */
const settleQuietMs = () => Number(process.env.WEBHAND_SETTLE_QUIET_MS) || SETTLE_QUIET_MS;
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
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  const isLoading = () => {
    for (const el of document.querySelectorAll(LOADING_SELECTOR)) {
      if (isShown(el)) return true;
    }
    return false;
  };
  const start = performance.now();
  let last = start;
  const observer = new MutationObserver(() => { last = performance.now(); });
  observer.observe(document, {subtree: true, childList: true, attributes: true, characterData: true});
  const check = () => {
    const now = performance.now();
    const loading = isLoading();
    const cap = loading ? ${activeCapMs} : ${capMs};
    if (now - start >= cap ||
        (document.readyState === 'complete' && !loading && now - last >= ${quietMs})) {
      observer.disconnect();
      resolve();
    } else setTimeout(check, 25);
  };
  check();
})`;
};
