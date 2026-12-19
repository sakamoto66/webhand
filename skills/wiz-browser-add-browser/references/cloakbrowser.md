# CloakBrowser (Docker)

[CloakBrowser](https://github.com/CloakHQ/cloakbrowser).

```json
{
  "type": "local",
  "command": "docker",
  "args": ["run", "--rm", "--name", "wiz-{id}", "-p", "127.0.0.1:{port}:9222", "--shm-size=1g",
           "-v", "wiz-browser-cloakbrowser-cache:/root/.cloakbrowser",
           "-e", "CLOAKBROWSER_LICENSE_KEY", "cloakhq/cloakbrowser", "cloakserve"],
  "stop": { "command": "docker", "args": ["stop", "-t", "12", "wiz-{id}"] },
  "startup_ms": 60000
}
```

`-e CLOAKBROWSER_LICENSE_KEY` passes the key by name, so its value is in no file or command line. `docker stop` lets it release its license seat. wiz-browser does not wait for a free seat: a start fails while all seats are in use.
