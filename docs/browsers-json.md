# `browsers.json` specification

English | [日本語](browsers-json.ja.md)

The file that defines the browsers wiz-browser can use. For an overview and how to add one, see [Browsers](engines.md).

## Where it lives

| Order | Place |
| --- | --- |
| 1 | Built-in definitions (`chrome`, `chrome:windows`, `headless-shell`) |
| 2 | User: `~/.wiz-browser/browsers.json` (under `WIZ_BROWSER_HOME` when set) |
| 3 | Project: `browsers.json` in the first `.wiz-browser/` found from the working directory upwards (searched below the home directory only) |

- Later wins. An entry replaces the earlier one of the same name whole; keys are not merged.
- Files are read on each call, so an edit needs no restart. A running session keeps the definition it started with.
- A project file is used without approval. It can run commands and send environment variables elsewhere, so review it in a cloned repository.

## Shape

```json
{
  "default": "lightpanda",
  "browsers": {
    "lightpanda": {
      "type": "local",
      "command": "lightpanda",
      "args": ["serve", "--host", "127.0.0.1", "--port", "{port}"]
    }
  }
}
```

| Key | Type | Required | Meaning |
| --- | --- | --- | --- |
| `default` | string | no | Browser used when none is named. May be `auto`. The project's wins over the user's |
| `browsers` | object | no | Name to definition |

- A name starts with a letter or digit and may contain letters, digits, `_` `.` `:` `-`. `auto` is reserved.
- Unknown keys, wrong types and empty strings are errors.
- The browser is chosen by `browser_do(browser)`, then `WIZ_BROWSER_ENGINE`, then `default`, then `auto`.

## Types

Every definition needs `type`: `local` or `remote`. A `local` one behaves differently with `ref`.

### `local` with `ref`: a built-in, changed

wiz-browser manages the launch, profiles and HAR, so everything built-in Chrome does works. The keys of the next section (`url`, `stop` and so on) are errors here.

| Key | Type | Required | Meaning |
| --- | --- | --- | --- |
| `ref` | `chrome`, `chrome:windows` or `headless-shell` | **yes** | The built-in to start from |
| `command` | string | no | Executable, a name on `PATH` or a path. Default: the built-in one |
| `args` | string array | no | Extra arguments |
| `env` | object of strings | no | Environment added for Chrome |

The entry can have any name. One named like a built-in replaces that built-in (it needs `ref` too, or it is an ordinary `local`). The features are those of the built-in `ref` names (`chrome:windows` has no `download_dir` or explore, `headless-shell` no window or saved profile).

### `local`: a command that serves CDP (no `ref`)

A wiz-browser daemon runs the command and holds the connection for the session.

| Key | Type | Required | Default | Meaning |
| --- | --- | --- | --- | --- |
| `command` | string | **yes** | | What to run |
| `args` | string array | no | `[]` | Arguments |
| `env` | object of strings | no | `{}` | Environment added for the command |
| `url` | string | no | `http://127.0.0.1:{port}` | CDP address |
| `stop` | `{command, args}` | no | | Run when the session ends, such as removing a container. `command` is required. Cut off after 30 s; failures are ignored |
| `startup_ms` | positive integer | no | `15000` | How long to wait for the start. `WIZ_BROWSER_STARTUP_MS` wins when longer |
| `compat` | boolean | no | `false` | `true` for an engine without real input or layout |
| `dedupe_targets` | boolean | no | `false` | `true` if it repeats `Target.attachedToTarget` |
| `allowed_domains` | boolean | no | `false` | `true` only if its CDP `Fetch` pauses every document request |

In `command`, `args`, `url` and `stop`, `{port}` is the free port it was given and `{id}` a name unique to the session. The command must stay in the foreground: when it exits, the session ends.

### `remote`: a browser elsewhere

Exactly **one** of `url` and `session` is required.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `url` | string | | A CDP address that already exists |
| `headers` | object of strings | `{}` | Headers sent when connecting |
| `session` | object | | An API that makes a browser per session |
| `env` | object of strings | `{}` | Values used to expand `${VAR}` |
| `startup_ms` | positive integer | `15000` | How long to wait for the start |
| `compat` | boolean | `false` | As for `local`. With `url` only |
| `dedupe_targets` | boolean | `false` | As for `local`. With `url` only, and not with `headers` |

Inside `session`:

| Key | Required | Meaning |
| --- | --- | --- |
| `create.url` | **yes** | URL of the request that makes a browser |
| `create.method` | no | Default `POST` |
| `create.headers` | no | Default: the entry's `headers` |
| `create.body` | no | Sent as JSON. `${VAR}` is not expanded |
| `url_from` | **yes** | Top-level reply field with the CDP URL |
| `id_from` | no | Top-level reply field with the session id |
| `delete.url` | **yes** if `delete` is given | URL of the request that ends it; `{session_id}` is the id |
| `delete.method` | no | Default `DELETE` |
| `delete.headers` | no | Default: the entry's `headers` |

Connections to the browser the API made use the entry's `headers`. `delete` is cut off after 5 s and its failures are ignored.

`url`, and the value `url_from` names, must be `http`, `https`, `ws` or `wss`.

## `${VAR}` expansion

- `${VAR}` is the environment variable; `${VAR:-default}` falls back when it is unset. An empty value counts as unset.
- Expanded in: `env` values; `command` and `args` with `ref`; `command`, `args`, `url` and `stop` of `local`; `url`, `headers` and the `session` `url` and `headers` of `remote`.
- An entry's `env` is also used to expand the entry's other values. `env` values cannot refer to each other.
- Unset with no default fails, naming the variable (`stop` and `delete` are skipped silently).
- Expansion happens when a browser is started or reached. Session state keeps the unexpanded definition.

## Limits of `local` (without `ref`) and `remote`

No window and no saved profile, and no `files`, `download_dir`, `har` or explore. `auth` works. Only a `local` entry with `allowed_domains: true` can run with `allowed_domains`.

## Check

```bash
wiz-browser doctor                    # file syntax and keys, unset variables, missing commands
wiz-browser doctor --browser NAME     # start it, drive it, stop it
```
