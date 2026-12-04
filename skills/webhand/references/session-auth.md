# webhand Sessions, Auth, and WSL Chrome

- **profile:NAME**: a saved webhand profile that keeps its sign-in. List the saved profiles from the catalog. If the service needs a login and no profile has it, offer to create one (using your question tool if available): run `webhand profile login NAME --url LOGIN_URL` as a background job, tell the user to sign in directly in the Chrome window and close it, and wait for the job to end.

- **--auth NAME**: start a new session already signed in with a login saved by `webhand auth save NAME`. Use it with `--session new` only: never with `--id` or `profile:NAME` (the CLI refuses). To make one, sign in during a `--headed` session (a `[person]` step), then run `webhand auth save NAME` before `finish`. `webhand auth list` shows the saved names. Unlike a profile, it works on every engine.

Before using a signed-in profile or `--auth`, tell the user that the signed-in pages are sent to Jev (TypeSafe). This is never the user's everyday Chrome profile. A saved login file is the sign-in itself: never print, paste or commit it.

On WSL, `--engine chrome:windows` uses the Windows Chrome (mirrored networking required). Use `--engine chrome` (default) for Linux Chrome.
