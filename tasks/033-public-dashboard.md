# Task 033: serve Night Control at a public address for approvals from a phone

Repository clone: the current working directory, based on main. Do not push.

Night Control (`packages/dashboard`) binds to 127.0.0.1:4180, and the approval messages the crew
posts to Discord and Slack link to `http://127.0.0.1:<port>` (`packages/tools/src/chat/deliver.ts`,
`FALLBACK_DASHBOARD_PORT`). A person reading the message on a phone cannot open that. The owner now
runs a Cloudflare Tunnel that forwards an `https://` address on the owner's domain to the local dashboard. The
server refuses it: `allowedHosts()` and the `Origin` check in `packages/dashboard/src/server.ts`
(around lines 365-380) answer 421 to any host or origin that is not loopback. That check is right and
stays; it needs one configured exception.

Add an optional environment variable `DASHBOARD_PUBLIC_URL` (read where the other variables are, in
`packages/core/src/env.ts`, and listed in `.env.example` with a one-line comment):

1. Valid only as an `https://` URL with a host and nothing else (no path other than `/`, no query, no
   user name or password). Anything else is an error that names the variable and never its value.
2. Night Control (`packages/dashboard/src/cli.ts` → `startDashboard`) accepts that URL's host as a
   `Host` and its origin as an `Origin`, in addition to the loopback ones. Every other host and origin
   still gets 421. The approval route still needs `DASHBOARD_APPROVAL_TOKEN` exactly as now.
3. Approval messages and any other dashboard link the crew posts to chat use
   `DASHBOARD_PUBLIC_URL` as the base when it is set, and `http://127.0.0.1:<port>` as today when not.
4. `docs/operating.md`: a short paragraph on reaching Night Control from a phone: set
   `DASHBOARD_PUBLIC_URL` to the address of a tunnel or reverse proxy that forwards to the local port,
   and keep `DASHBOARD_APPROVAL_TOKEN` secret, since anyone who can open the address can read the
   board.

Tests: the public host and origin are accepted and a different one still gets 421; a bad URL is an
error naming only the variable; an approval message links to the public URL when it is set and to
127.0.0.1 when it is not.

Strict TypeScript, no `any`, tests beside the code, at least 80% line coverage on new code. No
network calls in tests. No secret or URL value in any error message.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Let Night Control answer at a configured public address"`
