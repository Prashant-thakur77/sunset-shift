---
title: External writes go through effect()
description: Every write outside the process must be journaled, reconciled and recorded by the effect() gateway, so a crash never repeats it. Logs carry no secrets and every agent step emits an event.
when: A pull request adds or changes code that writes to GitHub, SonarQube, Slack, Discord, email or any other remote, or that adds an agent step, a log line or an error message.
actions: Report a blocking finding for each remote write not wrapped in effect() from packages/core/src/effect.ts, each effect() without a reconcile that queries the remote, each log line or error that can print a secret value, and each agent step that emits no CrewEvent.
---

The order inside `effect()` is ledger lookup, reconcile, act, commit. Each `act` must leave a trace the
remote can be asked about: a branch name, a marker in the pull request body or a comment marker.

- No direct `fetch`, Octokit, SMTP or webhook call that writes, outside an `effect()` `act` or
  `reconcile`. A plain GET that sends no secret and changes nothing is a read, not a write.
- Writes that leave the machine (pushes, pull requests, comments, messages, changes on a service)
  go through `effect()`. A worktree below `SUNSET_HOME` is a disposable local copy: creating,
  resetting, cleaning and building in it are repeatable and are not external writes. They must still
  be safe to repeat after a crash, stay inside `SUNSET_HOME` and leave a `CrewEvent`.
- No secret values in logs, events, fixtures or errors. Name the variable instead.
- Every agent step emits a `CrewEvent` with `ts`, `epoch`, `agent` and `kind`.
