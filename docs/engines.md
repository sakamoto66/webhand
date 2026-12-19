# Browsers (`browsers.json`)

English | [日本語](engines.ja.md)

wiz-browser has the Chrome family built in: `chrome`, `chrome:windows` and `headless-shell`, all `local` definitions in [`assets/browsers.json`](../assets/browsers.json). Every other browser is defined in `browsers.json`, shaped like an MCP server list.

## Built in

| Name | Runs | Window, `[person]`, recording, `profile` | `files`, `download_dir`, `har` | `allowed_domains` |
| --- | --- | --- | --- | --- |
| `chrome` | Linux `google-chrome` | yes | yes | yes |
| `chrome:windows` | Windows `chrome.exe` from WSL ([setup](reference.md#using-windows-chrome-from-wsl)) | yes | `files`, `har` only | yes |
| `headless-shell` | `chrome-headless-shell` | no | yes | yes |

`auto` (the default) takes `headless-shell` when the run needs no window or profile and one is installed or defined, else `chrome`.

## Adding a browser

```bash
npx skills add sakamoto66/wiz-browser
```

Then ask your coding agent, for example "add Lightpanda to wiz-browser". The skill's [templates](../skills/wiz-browser-setup/references/) cover Lightpanda, Obscura, Kitesurf, CloakBrowser, any Docker image, a CDP address and Cloudflare Browser Run. The same skill switches or removes a browser and diagnoses a failing setup with `doctor`. You can also write the file yourself.

## The file

- `~/.wiz-browser/browsers.json` for you, `.wiz-browser/browsers.json` for a project. A project entry replaces yours of the same name whole, and either replaces a built-in of that name.
- Which browser a run uses: `browser_do(browser)`, then `WIZ_BROWSER_ENGINE`, then `default`, then `auto`.
- Two types: `local` (started on this machine: a command that serves CDP, including `docker run`, or with `"ref": "chrome"` and the like, a built-in with changes), `remote` (a CDP address, or an API that makes a browser per session). Every key is in the [`browsers.json` specification](browsers-json.md).
- `${VAR}` and `${VAR:-default}` are filled when the browser is started or reached. The session state keeps the unfilled definition.
- `local` (without `ref`) and `remote` browsers have no window or saved profile unless a `local` entry defines `headed` or `profile`. Recording needs a window a person can use (`headed`). `files`, `download_dir` and `har` work on a `local` browser as far as it can; a `remote` one has only `har`. `auth` works. Only a `local` entry with `allowed_domains: true` can run with allowed domains.
- When a connection times out because a tab never got its first document, that tab is closed and the connection made once more, on every browser that answers `Target.closeTarget`.

> A project `browsers.json` is used without approval. Whoever can change it can run commands on your machine and send your environment variables elsewhere. Review it in a repository you cloned.

## Checking

```bash
wiz-browser doctor                    # the file's syntax and keys, unset variables, missing commands
wiz-browser doctor --browser NAME     # start it, click, try a second tab, window.open, (if declared) allowed_domains, upload, download and HAR, stop it (no Jev call)
```

## Moving from 1.0 engine names

`--engine` and the engine-specific environment variables are gone. `WIZ_BROWSER_ENGINE` now takes a browser name, so an entry can keep the old name.

| 1.0 | Now |
| --- | --- |
| `chrome`, `chrome:windows`, `headless-shell` | built in, unchanged |
| `lightpanda`, `obscura`, `cloudflare:chrome`, `cloudflare:kitesurf`, `docker:cloakbrowser`, `docker:kitesurf`, `docker` | an entry from the templates |
| `WIZ_BROWSER_OBSCURA`, `WIZ_BROWSER_OBSCURA_ALLOW_PRIVATE` | the entry's `command` and `args` |
| `WIZ_BROWSER_*_IMAGE`, `WIZ_BROWSER_*_ARGS`, `WIZ_BROWSER_DOCKER_PORT` / `CMD` / `CDP_PATH` | the entry's `args` and `url` |
| `WIZ_BROWSER_*_URL`, `WIZ_BROWSER_CDP_URL` | a `remote` entry with `url` |

CloakBrowser's wait for a free license seat has no equivalent.
