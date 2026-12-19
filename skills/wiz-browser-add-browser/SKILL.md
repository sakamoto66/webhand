---
name: wiz-browser-add-browser
description: Add a browser to wiz-browser by writing a browsers.json entry, then confirm it with `wiz-browser doctor`. Use when asked to add, set up or switch wiz-browser to a browser such as Lightpanda, Obscura, CloakBrowser, Kitesurf, a Docker image, Cloudflare Browser Run, a remote CDP address, or another Chrome build.
---

# Add a browser to wiz-browser

wiz-browser has Chrome, Windows Chrome and the headless shell built in. Every other browser is an entry in `browsers.json`, shaped like an MCP server list.

## Steps

1. Pick the entry. Read the matching file under `references/`; for anything else, use `references/fields.md`.
2. Ask where it goes, unless the user already said:
   - `./.wiz-browser/browsers.json`: this project, usually committed to Git.
   - `~/.wiz-browser/browsers.json`: this user, all projects.
3. Merge the entry into the file's `browsers` object, keeping the other entries. Set `default` only if the user wants every run on it.
4. Write secrets as `${VAR}` and tell the user which environment variables to set in their shell. Do not put a key or token in the file.
5. Run `wiz-browser doctor`, then `wiz-browser doctor --browser NAME`. The second starts the browser, clicks a button on a blank page, tries a second tab and `window.open`, and stops it, with no Jev call. A WARN on `second tab` or `window.open` means that one does not work in this browser, while the other steps do; tell the user which. With `allowed_domains: true` it also tries the block and explore mode: on FAIL remove the key; on WARN tell the user what it says is not verified or not seen. A `local` entry without `ref` is also tried for `files`, `download_dir` and `har`; tell the user which give a WARN, as a download or a HAR then goes missing without an error. For a remote browser it connects to the service, so say that first. Without a global install, use `npx -y wiz-browser@latest`.
6. Report each step's result. On a failure, fix the entry from the step that failed and run it again.

Use the browser with `browser_do(browser: "NAME")`, or `default` in the file, or `WIZ_BROWSER_ENGINE=NAME`.

## What to tell the user

- A project `browsers.json` is used without any approval: whoever can change it can run commands on their machine and send environment variables elsewhere. Review it in a cloned repository before using wiz-browser there.
- With a remote browser, opened pages and `auth` logins are sent to that service.
- `local` (without `ref`) and `remote` browsers have no window and no saved profile (a `local` entry has them only with `headed` and `profile`). Explore mode needs a `local` entry with `allowed_domains: true`, and recording a `headed` one; `remote` has neither. A `remote` browser takes no file upload or download and no HAR. `auth` works.
