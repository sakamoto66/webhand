/**
 * Base error class for user-facing configuration, input, and domain errors.
 * The CLI maps any WizBrowserError to CliExit (exit code 1) in one place.
 */
export class WizBrowserError extends Error {
  override name = "WizBrowserError";
}

/** A session, profile, login, or browser startup/shutdown problem. */
export class SessionError extends WizBrowserError {
  override name = "SessionError";
}

/** A playbook or site profile cannot be used as written. */
export class PlaybookError extends WizBrowserError {
  override name = "PlaybookError";
}

/** An expectation string given to `check` is malformed. */
export class ExpectationError extends WizBrowserError {
  override name = "ExpectationError";
}

/** Invalid options given to `extract`. */
export class ExtractError extends WizBrowserError {
  override name = "ExtractError";
}

/** Invalid options given to `--explore`. */
export class ExploreError extends WizBrowserError {
  override name = "ExploreError";
}
