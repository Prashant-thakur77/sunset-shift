# 096: a night waits for the network to come back

Today three machine faults in a row stop the process (task 067), the supervisor starts it again, and
at `MAX_FAULT_STOPS` stops with one cause the night ends for good. With no internet for five to ten
minutes that happens within minutes, and a night of 156 repositories is over because of a router. The
network of this machine dropped twice today. A lost network is not a fault that a restart repairs: the
crew must wait and go on.

1. Add a small network watch in `packages/core/src` (or beside the night, where it fits best). `isUp()`
   asks the services the night cannot do without: GitHub's API and SonarQube Cloud, with a plain
   unauthenticated request and a time limit of 5 seconds each. An answer with any HTTP status means
   reachable. The network counts as lost only when none of them can be reached, so an outage of one
   service changes nothing here. The probe is injected in tests; no test touches the network. Use the
   configured base addresses of the two clients where the crew has them.
2. In `packages/crew/src/night.ts`: when a module ends with `machineFault` (also when an attempt ends
   as `retry`, if the change stays small there), ask the watch once. If the network is lost:
   - the module is put back unended, as a module of a stopped row is, and the fault is not counted in
     the row; the row and `controller.fault_stop` never see it;
   - nothing new starts; modules that are running go on and are treated the same when they end;
   - the watch asks again every 30 seconds, until the network is back or the window or the budget
     closes. The window's end, a stop signal and a drain still work at once while it waits;
   - then work goes on with the modules that were put back.
   If the network is up, everything stays as it is today.
3. The same wait before the first module of a night: a night that starts with no network waits for it
   and then starts; it does not park the fleet or use up the supervisor's restarts. Look at what the
   Scout and the preflight do without a network and make the wait come before them.
4. The existing limits per module (`maxEnvironmentRetries`, `MAX_RUN_ATTEMPTS`) must not be used up by a
   lost network. Say in the final text how you made sure.
5. A module that keeps failing while the network is up is still stopped by the existing row. Add a
   guard so the wait cannot loop for ever on one module: after 3 put-backs of one module for the
   network in one night, its next fault counts as today.
6. Events: `controller.network_lost` (when, which services) and `controller.network_back` (how long it
   was gone), each once per outage, with a plain sentence in `packages/core/src/plain-log.ts`. A process
   that is killed and started again during an outage goes on waiting. The Morning Report says how
   often and how long the network was gone when it was, in one sentence; add it where the report
   states facts about the night, taken from the events.
7. The heartbeat goes on during the wait and says that it waits for the network, so the status command
   and the dashboard do not show a hung night.
8. Tests beside the code: lost for three probes and then back, with three modules running: all three end
   normally, no fault stop, one lost and one back event; one service down only: as today; no network at
   the start; window ends during the wait; the guard of point 5; a stop signal during the wait.
9. Run the tests of the files you changed, `packages/crew/src/night.test.ts`,
   `packages/core/src/plain-log.test.ts`, then `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run. Do not
change `scripts/supervise.sh`.
