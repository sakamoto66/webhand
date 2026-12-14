/** Shared CLI option builders. */

import type { OptionSpec } from "../args.ts";
import { CHROME_ENGINE_CHOICES } from "../engines/chrome.ts";
import { defaultChromeEngine } from "../engines/index.ts";

export function chromeEngineOption(): OptionSpec {
  return {
    name: "engine",
    type: "string",
    choices: [...CHROME_ENGINE_CHOICES],
    default: defaultChromeEngine(),
    help: "Which Chrome to use: chrome (Linux, default) or chrome:windows (Windows Chrome on WSL with mirrored networking)",
  };
}
