# State Wars — Browser-only GitHub → Cloudflare Workers deployment

This package deploys the complete State Wars application: the web interface, the Cloudflare Worker API, WebSocket matchmaking, and the SQLite-backed Durable Object arena. **Do not deploy this as a Cloudflare Pages static site.** The multiplayer service depends on a Worker and a Durable Object.

No local terminal, Node.js installation, Wrangler CLI, or local build is required. The only local action is extracting this ZIP with your operating system's file manager so its files can be uploaded to GitHub in a browser.

## 1. Put the source into GitHub

1. Download and extract `State-Wars-Browser-Deploy.zip` using File Explorer (or your normal archive utility).
2. Open the extracted `State-Wars` folder. Its contents should include `wrangler.jsonc`, `package.json`, `public`, `src`, and `test` directly. Do not upload the ZIP as a single file, and do not create an extra nested `state-wars/state-wars` folder in the repository.
3. On GitHub, create a new repository named **state-wars**. Choose Public or Private as you prefer. Do not initialize it with a README, license, or `.gitignore`; the package already includes those files.
4. Open the empty repository. Choose **Add file → Upload files**. Drag the *contents* of the extracted `State-Wars` folder into the browser upload area (you can select the files and folders together). The package is well below GitHub's browser-upload limits.
5. Commit the upload to the `main` branch with a message such as `Add State Wars v1.0`.

GitHub's browser uploader accepts files and folders, with a maximum of 100 files per upload and a 25 MiB per-file browser upload limit. Official instructions: https://docs.github.com/en/repositories/working-with-files/managing-files/adding-a-file

## 2. Connect GitHub to Cloudflare Workers

1. Sign in to the Cloudflare dashboard and open **Workers & Pages**.
2. Choose **Create application**, then choose the GitHub option (not Pages / static-site upload).
3. Authorize the **Cloudflare Workers & Pages** GitHub App when prompted. Grant it access to the `state-wars` repository. Cloudflare's account authorization and repository installation are separate permission steps.
4. Select the `state-wars` repository and the `main` branch.
5. Use these build settings:

| Setting | Value |
| --- | --- |
| Worker name | `state-wars` |
| Root directory | Leave blank / repository root |
| Build command | `npm run verify` |
| Deploy command | `npm run deploy` |
| Preview command | Leave Cloudflare's default initially; you can disable preview builds until production is verified |
| Production branch | `main` |

6. Save and deploy. Cloudflare installs the dependencies from `package.json`, runs the test and syntax checks, then runs the Wrangler deploy script. The default Worker name must remain **state-wars**, matching `name` in `wrangler.jsonc`.

Cloudflare's official guides:
- GitHub connection and automatic deploys: https://developers.cloudflare.com/workers/ci-cd/builds/
- Build command, deploy command, and root-directory settings: https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
- GitHub App authorization and repository access: https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/

## 3. What the first deployment provisions

Wrangler reads `wrangler.jsonc` and deploys all of the following together:

- The Worker entry point at `src/worker.js`.
- Static site assets from `public/`, served through the `ASSETS` binding.
- The `ARENA` Durable Object binding, using class `ArenaHub` from `src/arena.js`.
- The first SQLite Durable Object migration (`v1`) declared in `wrangler.jsonc`.
- WebSocket requests at `/ws` and `/api/*` routed through the arena Durable Object.

You do **not** need to create the Durable Object manually in the dashboard or make a separate Pages project. The Wrangler config is the source of truth for the Worker, asset binding, Durable Object binding, and migration.

## 4. Verify the live game

1. Wait for the Cloudflare build to finish with a successful status. Open the Worker URL shown in the Cloudflare dashboard (the `*.workers.dev` address, unless you later add a custom domain).
2. Open the deployed game in two independent browser sessions (for example, a normal window and a private window, or two devices).
3. Choose different states/UTs and start Quick Match in both sessions. They should pair through the live arena.
4. Complete a duel. Confirm that the result appears and the ranked table updates. Practice Run is intentionally unranked and does not add leaderboard points.
5. Check the Cloudflare Worker build history and logs if the game does not load or the WebSocket duel cannot connect.

## 5. Updating the game later — still browser-only

Edit a source file in GitHub using the file editor or upload its replacement through **Add file → Upload files**. Commit the change to `main`. Cloudflare Workers Builds will run the verification script and deploy the new version automatically. You do not need to re-upload anything to Cloudflare manually.

## Important safeguards

- Keep `name: "state-wars"` in `wrangler.jsonc` aligned with the Worker name in Cloudflare. A mismatch causes the build/deploy to fail.
- Do not delete, rename, or rewrite the existing Durable Object migration tag `v1` after it has been applied. Future schema changes should use a new migration tag.
- Keep `src/questions.js` on the Worker side. The answer key is not intended to be shipped as a browser asset.
- The game uses anonymous browser IDs and self-selected state/UT teams. These are game choices, not verified identities or residence.
- One global Durable Object coordinates matchmaking and rankings so every player sees the same arena. This is straightforward for an initial launch but is a single coordination point; before a major viral campaign, plan rate limits, abuse controls, monitoring, and a scaling strategy.
- State scores represent points earned by people who selected each team in this game. They are not measurements of intelligence, education, or the worth of residents.

## Troubleshooting

**Cloudflare says the Worker name is inconsistent:** edit the Worker name in Cloudflare or keep it as `state-wars`. The repository's `wrangler.jsonc` currently defines `state-wars`.

**Build cannot find `wrangler`:** confirm the repository root contains `package.json`, `packageManager` is `npm@10.9.2`, root directory is blank, and Cloudflare's automatic dependency installation has not been disabled.

**The site loads but multiplayer does not:** confirm that this is a **Workers** deployment (not Pages static upload), the build deployed successfully, and the `ARENA` Durable Object binding and `v1` migration remain in `wrangler.jsonc`.

**The deployment fails during `npm run verify`:** open the failed build in Cloudflare's build history. The `test` step runs the Node test suite; the `check` step validates JavaScript syntax. Fix the reported issue in GitHub and commit again.
