# SiteNote

SiteNote is an open-source notebook for reviewing websites and files. Draw on a working preview, leave feedback with a screenshot, and compare the before and after views when a fix is ready. The notebook keeps each note, its markup, and its review history together.

[Open SiteNote](https://sitenote.dpdns.org/) · [What’s new in 0.6.0](CHANGELOG.md#060---2026-12-22)

## Choose a notebook

| Mode | What you can do |
| --- | --- |
| **Zephyr** | Send a client link so reviewers can browse the preview, leave feedback, and approve fixes or request more work. Sign in to create the link. Recipients can use a valid invitation without an account. |
| **Slate** | Keep notes private and hand work to your coding agent through MCP. Start temporarily without an account, or sign in to save a private notebook and return to it on another device. |

A temporary Slate notebook keeps notes and snapshots in memory for up to one hour and can be lost if the Worker restarts. Signing in from the notebook lets you save the submitted notes and snapshots or move them into a shareable Zephyr notebook. Finish any open drafts before moving the notebook. To recover older notebooks stored with a Developer Key, choose **Open older notebooks** from the account menu.

To use Google and GitHub with the same notebook library, sign in to the account that already has your notebooks. Open your avatar menu, choose **Link sign-in methods**, then use **Connected accounts → Connect account** to add the other provider. Once connected, you can use either provider to sign in to that account. If you already created two separate SiteNote accounts, linking providers does not merge their notebooks.

## Start a review

| Preview source | What to connect |
| --- | --- |
| **Live URL** | Enter a public HTTPS address. The live preview loads directly. Signed-in owners can also review a still with Cloud Render when configured. |
| **Localhost** | Enter the port where your development server is running, then run the bridge command SiteNote provides on the same computer. |
| **File / folder** | Run the bridge with a supported HTML, PDF, or image file, or point it at a static folder with an `index.html`. |

1. Create a notebook and open the preview. For a local source, keep the bridge terminal running while people review.
2. Use **Browse** to navigate and **Marker** or **Text** to leave feedback. SiteNote adds a before image automatically when the preview supports capture. You can share without an image or add one from **Draft options**.
3. In Zephyr, use **Invite client** to copy the client link. Keep the developer URL and bridge command private. An invitation grants access to its notebook until it expires or you revoke it.
4. After applying a fix, reload the preview, choose **Mark fixed**, and attach an after image. Send the **Review fixes** link so the client can compare the images and choose **Looks good** or **Needs more work**.

Browsers enforce each site's framing and cookie rules. Use **Open site** to view a URL separately when it blocks embedding. The local bridge relays HTTP requests and scopes server-set cookies to the current preview. Apps that depend on upstream WebSockets, JavaScript cookie access, or persistent browser storage can have limited preview support. [Preview setup and troubleshooting](docs/SETUP.md#connect-a-preview) · [Report a preview issue](https://github.com/Sayyedhash888/SiteNote/issues/new?template=preview.yml). Leave out private URLs and credentials.

## Cloud Render on Workers

Set the optional Worker secrets with `npx wrangler secret put BROWSER_WORKER_URL` and `npx wrangler secret put BROWSER_WORKER_TOKEN`. Use the HTTPS service origin and the raw bearer token for your Playwright + LiquidAI/d1-2B service. For local Worker development, put both in the ignored `.dev.vars` and use Clerk sign-in. Run `npm run build` to type-check the cloud modules and dry-run the Worker build.

Signed-in owners have full Cloud Render controls. When browser capture fails on a public Live URL, the configured Worker can also render a still for active guests. Reviewers check the fresh view before attaching it. Guest requests use the room invitation, are limited to one concurrent request and six attempts per rolling minute per room, and require the exact configured URL including the final landing URL. Use the final public address when creating a room. Standalone Node, local bridges and files keep their usual preview paths. Cloud Render sends the public Live URL, including its query and fragment, to the service. Avoid URLs with secrets. The service does not receive your browser session, notebook credentials or Clerk token. Configure browser-worker network isolation to block private destinations at connection time, including DNS changes, redirects and subresources. SiteNote's URL checks alone cannot enforce that boundary inside Playwright. [Browser isolation verification](docs/BROWSER-ISOLATION.md)

For public HTTPS on port 443, SiteNote checks the account's hostname preference and probes framing headers before opening the live iframe. Restricted hosts, manual Cloud Render selections and detected frame failures set a seven-day preference. Turning off Cloud Render returns to the live site for this view. Probe latency depends on the site and network. A slow frame can trigger fallback after 12 seconds. A cross-origin page can also appear loaded while blank or blocked. Use **Cloud Render** manually in that case.

Use **Pin mode** to select an element by pointer, touch or keyboard and share a comment. The snapshot is a still of the configured URL. Use the live iframe for navigation and drawing. **Refresh** and **Retry Fresh** request a new capture. The full capture and its diagnostics stay in the room's local IndexedDB cache until replaced or cleared. The notebook shares a bounded WebP and pin metadata. Diagnostics use the service's capture-wide signal. **Show All Raw Logs** reveals the console and request lists, including third-party noise.

## Connect a coding agent

In a developer review, go to **Settings → Workflow → Connect a coding agent**. Copy the Codex TOML or generic JSON configuration and follow the launcher instructions. An authorized agent can read feedback and markup, retrieve saved snapshots, and record fixes for you to verify. The launcher and local bridge use the credentials generated by SiteNote and can reconnect independently of your browser session. [MCP configuration and tools](docs/MCP.md)

## Run locally

Requires Node.js 22.13 or newer.

```sh
npm install
npm start
```

The homepage defaults to Orbit. Choose **Classic UI** in the Orbit account menu or Workspace footer to use the simpler homepage instead. **Switch to Orbit** changes it back. The choice is saved in the current browser, not in your account.

Open [localhost:3000](http://localhost:3000) for the standalone Express app. It uses SiteNote review links and credentials and stores data in a local SQLite file. To try a local preview, run `node demo.js 3210` in another terminal and enter `3210` under **Localhost** in SiteNote.

Use the Cloudflare Worker at [localhost:8787](http://localhost:8787) to develop against Clerk and the account notebook library. The Worker stores account and review data in SQLite-backed Durable Objects. Follow the setup below to run it with Clerk.

## Set up Clerk on Cloudflare Workers

1. Create a Clerk application on the Hobby plan. In its development instance, enable email address and password sign-in. [Clerk JavaScript setup](https://clerk.com/docs/js-frontend/getting-started/quickstart)
2. Copy `.env.example` to `.dev.vars` in the repository root. Set `CLERK_PUBLISHABLE_KEY` to the `pk_test_…` key and `CLERK_SECRET_KEY` to the matching `sk_test_…` key. Keep `DISABLE_AUTH=false` and run `npm run dev:cf`. Open [localhost:8787](http://localhost:8787) and choose **Sign in**. For networkless verification, set `CLERK_JWT_KEY` to the instance's PEM public key. Keep `.dev.vars` and production secrets out of Git. [Clerk token verification](https://clerk.com/docs/reference/backend/verify-token)

For local Worker development without Clerk, set `DISABLE_AUTH=true` in `.dev.vars`. The bypass only works on loopback and uses the Developer Key flow.

## Deploy to Cloudflare

1. Create a Clerk production instance for your HTTPS SiteNote domain. Add the records Clerk lists for your domain and finish certificate setup. [Clerk production setup](https://clerk.com/docs/guides/development/deployment/production)
2. In the Cloudflare Worker under **Settings → Variables and Secrets**, set `CLERK_PUBLISHABLE_KEY` as a variable and `CLERK_SECRET_KEY` as an encrypted secret from that production instance. Keep `DISABLE_AUTH=false`. For a first deployment, put the two keys in an ignored `.env.production` file and run `npm run deploy -- --secrets-file .env.production` from a Cloudflare-authenticated terminal. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
3. For an existing Worker with both keys configured, run `npm run deploy`. Wrangler is configured to preserve dashboard variables. This repository also deploys on pushes to `master` when `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are configured as GitHub Actions secrets. After deployment, verify that signing in opens the notebook library and that an invitation opens in a signed-out browser. [Cloudflare GitHub Actions setup](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

## Check a change

```sh
npm test
npx wrangler deploy --dry-run
```

The test suite covers access roles, review state transitions and retries, snapshot persistence, and relay isolation. The dry run checks that Wrangler can assemble the Worker and browser assets. [Browser test commands](docs/SETUP.md#verify-a-change)

## Documentation

- [Product guide](docs/PRODUCT.md) for reviews, snapshots, invitations, and history
- [Setup and hosting](docs/SETUP.md) for the local bridge, deployment, and testing
- [Coding agent integration](docs/MCP.md) for MCP and OpenCode
- [Changelog](CHANGELOG.md) for releases
- [Specification](docs/SPEC.md) and [architecture diagram](docs/architecture.svg) for implementation details
