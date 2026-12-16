# 019 Night Control dashboard

Read `docs/plans/build.md`. Depends on 017.

## Build, in `packages/dashboard`

1. A read-only server over the stores and the run directory, on localhost by default. `GET /api/night/<epoch>` gives the state, and a server-sent event stream gives new events, with `Last-Event-ID` for reconnecting. The only write is an approval, which needs a token.
2. One page in plain TypeScript and CSS, with no outside requests:
   - header: epoch, time running, budget used, and repeated side effects
   - module map: one tile per module, coloured and labelled by state, grouped by repository, with dependencies on hover or focus
   - live log, with refusals marked and their evidence one click away
   - durability counters: kills, steps resumed, journal hits, steps run again
   - approval inbox
   - burn-down against the end-of-life date
   - links to the trace, SonarQube and Gitar, shown only if they exist
3. State is never shown by colour alone. Keyboard use works everywhere, reduced motion is respected, and text meets WCAG AA contrast.
4. Design: a night control room. Dark by default with a light theme, one warm accent for the sunset, a monospaced face for the log and a clear sans-serif for the rest, calm, with no decoration that carries no information. It must be readable in a 1080p recording.
5. Replay: `?epoch=<old>&speed=60` plays a finished night from its log, with a clear "replay" label.

## Accepted when

- The API answer before and after a restart of the crew is the same for the same stores.
- With 200 modules and 50,000 events the page opens in under two seconds on this machine.
- Evidence text containing HTML is shown as text.
- The replay label can not be hidden by a URL parameter.
