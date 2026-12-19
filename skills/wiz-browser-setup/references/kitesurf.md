# Kitesurf (Docker)

[Kitesurf](https://github.com/cloudflare/kitesurf) is not Chromium. It does not expose elements inside iframes, and `window.open` gives no tab to switch to. For the hosted one, see `cloudflare.md`.

On Linux (host networking, so pages on the host's `127.0.0.1` can be reached):

```json
{
  "type": "local",
  "command": "docker",
  "args": ["run", "--rm", "--name", "wiz-{id}", "--network", "host",
           "-e", "KITESURF_HOST=127.0.0.1", "-e", "KITESURF_PORT={port}", "ghcr.io/cloudflare/kitesurf"],
  "url": "ws://127.0.0.1:{port}/devtools/browser",
  "stop": { "command": "docker", "args": ["rm", "-f", "wiz-{id}"] },
  "dedupe_targets": true,
  "startup_ms": 60000
}
```

Elsewhere, replace `--network host` and the two `-e` options with `"-p", "127.0.0.1:{port}:8787"`.
