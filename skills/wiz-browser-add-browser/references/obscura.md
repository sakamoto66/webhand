# Obscura

Install [Obscura](https://github.com/h4ckf0r0day/obscura). Use `obscura` if it is on `PATH`, else the full path.

```json
{ "type": "local", "command": "obscura", "args": ["serve", "--port", "{port}"], "compat": true }
```

It refuses loopback and private addresses. Add `"--allow-private-network"` to `args` only for local test pages. It cannot enforce `allowed_domains`. `window.open` is ignored. Downloads do not work. A HAR has no POST bodies.

Uploads work only with `"--allow-file-access"` in `args`. Add it only if the user wants uploads, and tell them that it also lets any client of its debugging port open `file://` pages.
