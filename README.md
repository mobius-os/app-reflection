# Reflection

Möbius learns from the friction its agents actually hit.

1. **Agents log friction as it happens.** Every chat gets Reflection's
   `log_friction` tool and a short note on when to use it. Each entry records
   the exact moment it was logged, so it can be revisited later.
2. **Once a week, if new friction is waiting, Reflection works through it in
   the background.** It traces each root cause, checks whether it has been
   fixed since, and asks the logging agent why it acted as it did when the
   friction seems to come from its instructions. Then it writes a report. On
   weeks with no new friction, no report is written.
3. **It proposes, but never fixes, in that run.** Decisions to consider
   appear in the report; they do not hold the run open, and no notification
   is sent. Problems already fixed since are reported too.
4. **Then it brings the proposals to you.** In one Reflection proposals
   chat in your chat list, it re-checks every open proposal against current
   source, drops the ones fixed since or not repeated for four weeks, and
   looks through the week's chats for work agents keep redoing by hand that a
   skill, a tool, or an app could take over. One card lists the most valuable;
   select the ones to make, and that chat makes them. Each week's card
   replaces the last; a missed week catches up on the next run.

The app has three tabs: **Reports** (each run's report with its chat),
**Backlog** (waiting, fixes proposed with a link to the proposals chat, done,
each linked to the chat where it happened), and **Settings** (which agent runs
it, the run day and time, and run now).

## Access

The Reflection chat declares **Admin** access. Tracing a cause means reading
Möbius's own source and history, its skills, the chat where the friction was
logged (and forking it to ask why), and other apps' code; it commits its report
to your Möbius history, and a fix you approve in that chat changes Möbius or an
app. A confined scope reaches none of those. Agents that log friction never
need Reflection's access: `log_friction` only appends to Reflection's storage.

## Pieces

| File | Role |
|---|---|
| `service.py` | The `log_friction` tool: appends to `friction.jsonl` in app storage |
| `reflection-core.md` | The note every chat gets about when to log friction |
| `fetch.sh` | Weekly job: opens a Reflection chat when anything is pending, waits for it, then gives the proposals chat its turn |
| `friction_queue.py` | Lists entries still without an outcome; records outcomes and proposal decisions |
| `digest.py` | When the weekly digest is due, which chat notes are owner work, and where their review resumes |
| `reflection.md` | What the Reflection chat does |
| `index.jsx`, `friction.js`, `schedule.js` | The app screen |

## Install

Open the **App Store** in Möbius, find **Reflection**, and tap **Install**, or
install from URL:

```
https://raw.githubusercontent.com/mobius-os/app-reflection/main/mobius.json
```

## License

MIT — see [LICENSE](LICENSE).
