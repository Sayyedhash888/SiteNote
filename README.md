# SiteNote

SiteNote is a shared notebook for reviewing websites. Mark up a live preview, share feedback with a snapshot, and compare fixes before approving them.

- **Client Review** gives clients a private invitation to leave feedback and review fixes.
- **Flight Deck** keeps notes private and connects them to your coding agent.

[Open SiteNote](https://sitenote.dpdns.org/) · [What’s new in 0.4.2](CHANGELOG.md#042---2026-12-02)

## Run locally

Requires Node.js 22.13 or newer.

```sh
npm install
npm start
```

Open [localhost:3000](http://localhost:3000) and choose **Live URL**, **Localhost**, or **File / folder**. For the local Worker runtime, run `npm run dev:cf`.

## Documentation

- [Product guide](docs/PRODUCT.md) for reviews, snapshots, invitations, and history
- [Setup and hosting](docs/SETUP.md) for the local bridge, deployment, and testing
- [Coding agent integration](docs/MCP.md) for MCP and OpenCode
- [Changelog](CHANGELOG.md) for releases
- [Specification](docs/SPEC.md) and [architecture diagram](docs/architecture.svg) for implementation details
