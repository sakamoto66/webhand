# Lightpanda

Install [Lightpanda](https://lightpanda.io) so `lightpanda` is on `PATH`.

```json
{
  "type": "local",
  "command": "lightpanda",
  "args": ["serve", "--host", "127.0.0.1", "--port", "{port}",
           "--load-resources", "stylesheet", "--load-resources", "iframe", "--load-resources", "image"],
  "allowed_domains": true
}
```

Limits: `file:` URLs cannot be opened (serve pages over HTTP); one tab only; downloads and HAR do not work; no upload inside a frame; layout and screenshots are simulated, so Vision fallback and `visual:` checks are unreliable.
