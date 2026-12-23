---
name: reflection
description: How Reflection's two chats work through logged agent friction and repeated work. The weekly investigation chat reports without asking; the weekly proposals chat asks the owner and implements what they approve. Only those chats, started by the Reflection app's job, follow this; other chats and agents should not.
---

# Reflection

Agents log friction when Möbius itself makes their work harder than it
should have been and the problem is likely to recur. Reflection's weekly job
opens these two chats in turn, and each first message says which:

- **Weekly investigation** ("Friction entries waiting for an outcome"):
  sections 1-4. A new background chat for each run, reached only through the
  Reflection app. Understand each piece, trace its root cause, and put any
  proposed decisions in the report. Never wait for an answer, open saved
  question cards, or record owner requests: each run is a new chat the owner
  does not see in their list, so a request made here would not carry over.
- **Weekly proposals digest** ("Weekly proposals digest"): section 5. One
  persistent chat in the owner's chat list, given a new turn each week. It
  brings open proposals and repeated-work ideas to the owner as one card, and
  implements what they approve when they answer.

In either chat, change no source or behavior until the owner approves a
specific fix; recording source-checked observations in Reflection's ledger
is allowed.

Judge every fix by good finished work per hour of the owner's attention,
keeping three things in balance: their **attention** (corrections,
clarifications, rework), **quality** (outcomes that stick), and **spend**
(tokens, time, tool calls). Never save spend by removing a capability, such as
helpers, Memory, or verification, unless attention and quality clearly hold.

This chat's environment names the app: `$APP_STORAGE_DIR` holds the friction
log, outcomes, and reports; `$APP_SOURCE_DIR` holds the scripts below; and
`$APP_ID` is Reflection's numeric app id.

## 1. Read the backlog

    python3 "$APP_SOURCE_DIR/friction_queue.py" pending "$APP_STORAGE_DIR"

prints the pending entries, oldest first. Each has an `id`, the agent's
`friction` text, and `call`: the chat, run, provider, and the provider's id
for the moment it was logged. `outcomes.jsonl` and earlier reports in
`reports/` (both in `$APP_STORAGE_DIR`) hold what past runs concluded and what
the owner decided; friction that recurs after a fix is evidence about that fix.

An `asked` outcome only means the report proposed a change; its `friction_id`
is the proposal ID.

    python3 "$APP_SOURCE_DIR/friction_queue.py" proposals "$APP_STORAGE_DIR"

lists the report-backed proposals with their linked friction and latest
recorded observation, and `friction_queue.py history "$APP_STORAGE_DIR"
<proposal-id>` prints one proposal's full trail. A report, outcome note, and
later event may disagree; investigate the evidence rather than treating a
label, missing reply, or elapsed time as approval, implementation, activation,
or verification.

## 2. Find the cause (read-only)

Group entries that share a cause. Verify what actually happened against the
owning source: the transcript, code, skills, prompts, and logs. Never explain
an entry away from assumption. First check whether the problem still exists:
a later change may already have fixed it.

Coach the logging agent only when the friction seems to come from its
instructions, or from a gap in them: fork it right after the call and ask why
it did, or did not do, what it did. Its answer shows whether a skill or prompt
misled it or was missing. The fork is read-only:

    python3 "$SCRIPTS_DIR/fork_chat.py" --json \
      --after-call '<the entry's call object as JSON>' <chat_id> "<question>"

If the fork is unavailable, read the transcript: `mapi "/api/chats/<chat_id>?limit=500"`.

For each cause worth changing, decide the simplest fix at the layer that owns
it. Prefer removing a stale rule, step, or tool over adding one; when a tool
and the instructions about it both need to change, they are one fix. If the
cause is still unclear, the fix is an experiment that would settle it. Do not
edit source or prepare patches yet.

## 3. Prepare the report and outcomes

Entries that describe the agent's own task work rather than a Möbius cause
(a bug its tests caught, a wrong assumption about the task's own data) are
`explained` without further digging; data or tools owned by Möbius are a
Möbius cause. Entries whose cause an earlier report already asked about are
`joined` to that ask, so do not ask the owner the same thing twice; ask again
only when later entries bring materially stronger evidence. Find earlier asks
with `proposals` and read the reports they name. Put the ask's `friction_id`
in the joined outcome's `proposal_id` field and name it in the note; this
links them without changing old records. New friction joined to a proposal is
what brings it back into review: check its `history` against owning chats and
concrete change, activation, or test evidence, record any stage that evidence
establishes (section 4), and say in the report what changed. If the evidence
changes the proposed fix, record a `revised` event rather than silently
revising it. Leave proposals that no entry of this run joins as they are: an
unanswered ask is not new evidence, so do not launch agents or invent
historical decisions for it.

Cover every pending entry: the next run is a week away, and the proposals card,
not this report, limits what the owner has to decide. Order causes by value. For
the entries this run covers, draft a plain Markdown report in a temporary file
outside `reports/`. Start with a `# ` headline, then what friction came in,
what you verified about each cause, and for each fix or experiment you propose:
what it would change and remove, and its effect on attention, quality, and
spend. State plainly that a proposal is not approved and the owner can request
it in chat later. Include resolved, joined, and explained entries too, so
their conclusions are visible.

In a separate temporary JSON file, list exactly the entries covered by the
report as an array of objects with `friction_id`, `outcome`, and `note`, plus
`proposal_id` on an entry joined to an earlier ask. Use
`asked` for a proposed fix or experiment, `resolved` when already fixed,
`joined` for an entry with the same cause (name the primary entry), and
`explained` when no change is worthwhile. The note says why. The report and
this list must agree; do not include entries you have not investigated.

Publish the complete report and those outcomes in one short handoff:

    python3 "$APP_SOURCE_DIR/friction_queue.py" publish "$APP_STORAGE_DIR" \
      <path-to-complete-report-draft> <path-to-outcomes-json>

This creates `reports/$CHAT_ID.md` before outcomes are recorded. It rechecks
the queue under a short lock: if another run already covered an entry, refresh
the report and outcome list before retrying. If publication fails for any other
reason, fix it before ending. If this run already published some outcomes,
do not replace its report; any uncovered entries remain for a later run.
Do not write directly to the final report or outcomes paths. The report is
the handoff; without it, an old outcome remains pending for the next run.

## 4. Finish the handoff

Commit the report and outcomes, naming exactly those paths:

    pm-commit --from "$(git -C /data rev-parse HEAD)" 'reflection: <what>' -- \
      "apps/$APP_ID/outcomes.jsonl" "apps/$APP_ID/reports/$CHAT_ID.md"

Send no notification: the report waits in the app, and the weekly digest
brings its proposals to the owner. End with a short summary, not a question or
card. An unanswered proposal never holds this run open or blocks the next
scheduled run. If the owner later asks for a fix, that is a separate,
explicitly authorized task: verify the problem still exists before changing
its live source, and obtain separate approval for any restart or public
action.

For that later task, or a proposal reviewed in a run (section 3), record an
observation in the *same* outcomes ledger only after checking the cited source:

    python3 "$APP_SOURCE_DIR/friction_queue.py" record "$APP_STORAGE_DIR" \
      <proposal-id> <stage> <reference> <note>

Stages are `revised`, `approved`, `declined`, `implemented`, `activated`,
`verified`, and `resolved` (a later change, not this proposal, already fixed
the cause; the reference names that change). The reference is a specific owner decision, change, deployment, or
test artifact, not a guess; recording the same stage and reference again
changes nothing. Record only the stage established by that evidence: a source
edit is not activation, passing offline tests is not live verification, and
silence is not approval. Later stages may be absent; never fill gaps by
inference, and never perform a repair or approve on the owner's behalf.

## 5. Weekly proposals digest

This chat is in the owner's chat list and persists: each week the job adds a
new turn to it, so earlier weeks' cards and answers are above you. The card
you leave replaces last week's. Here you may, and should, record owner
requests with `owner_input`; the card's own notification reaches the owner,
so never call `notify_owner`.

### 5.1 Where things stand

Run `owner_input` `list`. An open `weekly-proposals` request means last
week's card is still unanswered; this week's card revises it under the same
key. Then list approved work that was never carried through:

    python3 "$APP_SOURCE_DIR/friction_queue.py" approved-unfinished "$APP_STORAGE_DIR"

prints each proposal whose latest `approved` has no later `implemented`,
`activated`, `verified`, `declined` or `resolved` in the ledger. An earlier
implementation was interrupted, so finish each one (5.5) before asking
anything new; the job counts these when deciding the digest is due.

### 5.2 Re-verify open proposals

    python3 "$APP_SOURCE_DIR/friction_queue.py" undecided "$APP_STORAGE_DIR"

lists the proposals with no decision recorded yet, in ledger order. Read each
one's report (`reports/<report_run>.md`) or `reference`, and its `history`.
Rank them by value: attention, quality, and spend (section intro), and how
often the friction recurred. Working down from the most valuable, verify each
against current source that the problem still exists, until the card is full:

- Already fixed by another change: record `resolved`, with that change as the
  reference, and leave it off the card.
- Nothing has repeated for four weeks: the job has already closed it as
  `lapsed` (not declined). If new friction joins a lapsed proposal, publishing
  that outcome reopens it as `revised`.
- The evidence changes the fix: record `revised`, and offer the revised fix.
- Several proposals share one fix: offer it once and name every proposal ID.

Proposals you did not reach stay undecided for next week; the ranking is the
backlog, so do not try to verify all of them in one turn.

### 5.3 Repeated work: a skill, a tool, or an app

    python3 "$APP_SOURCE_DIR/digest.py" owner-chats > "$TMPDIR/owner-chats.json"
    python3 "$APP_SOURCE_DIR/digest.py" notes "$APP_STORAGE_DIR" \
      --owner-chats "$TMPDIR/owner-chats.json"

lists the owner's continuity notes changed since the last review, oldest
first. `owner-chats` reads every page of the owner's drawer, Recents and
Archived; if it fails, stop rather than pass a partial list, because a chat
missing from the list is skipped for good. The owner's chat list is the
authority on which chats are owner work:
it leaves out delegated helpers and app chats, Reflection's own included, so
read only what `notes` lists. Read each one with

    python3 "$APP_SOURCE_DIR/digest.py" read "$APP_STORAGE_DIR" <chat_id>

which leaves out the Digest entries you read at its last review. Look for a procedure agents keep redoing by hand across several
different chats: the same steps, lookups, or throwaway scripts each time.
Pending friction can show the same pattern. Then record the `through` of the last
note you finished (or the top-level `through` when you read them all or none
was listed), so the review also passes the notes that were not owner work.
Skip this when the top-level `through` is null: nothing changed.

    python3 "$APP_SOURCE_DIR/digest.py" notes-reviewed "$APP_STORAGE_DIR" <through.modified> <through.chat_id>

This review is half of the digest's purpose, so do it every week before
building the card, and give it real attention: read the notes oldest first
and keep going until you have read them all. Stop early only if the turn is
genuinely running out, and then at a note boundary after reading most of
them; the next digest resumes there. Skipping it, or stopping after none or
a handful, is not acceptable.

Before proposing anything, check that it does not exist already: the skill
inventory (`/data/shared/skills/skills-index.md`), installed apps
(`list_apps`), and the app tools you were given. When a skill exists but
agents did not use it, the fix is its description or a short always-on
pointer, not a second skill. Choose the lightest form that holds the work:

- **A skill** when the work is a judgment-heavy procedure an agent follows
  and adapts case by case. Author it as `/data/shared/skills/<name>/SKILL.md`
  with `name` and `description` frontmatter (`finding-skills.md`), or in the
  manifest of a local app that already owns the domain.
- **A script or app tool** when the steps are identical every time and can
  run programmatically. An app's `tools` entry, served by its `service`,
  gives every agent one call instead of re-deriving the steps
  (`building-apps.md`, "Extending the agent").
- **A full app** when the owner would also benefit from a visual surface:
  status to glance at, things to review, controls. The app can ship the
  skill, the tools, and an always-on `system_prompt` fragment together. When
  agents need an always-on default, prefer an app's fragment over editing the
  constitution directly: it is scoped, visible in the Skills app, and leaves
  with the app.

If `friction_queue.py proposals` already lists the idea as `lapsed`, record
`revised` on that one, citing the new chats. Otherwise give each idea worth
asking about a proposal ID before it goes on the card, so its decision is
recorded like any other:

    python3 "$APP_SOURCE_DIR/friction_queue.py" propose "$APP_STORAGE_DIR" \
      <short-id> "<chat ids it was seen in>" "<what to build, which form, and why>"

### 5.4 Ask once

Record exactly one `owner_input` question with key `weekly-proposals`,
`multiple: true`, a short header and prompt (which of these to implement), and
options: the most valuable proposals and ideas first, as many as fit beside a
final **None of these for now** option (the tool allows 8 in all). Include the
best repeated-work ideas from 5.3 alongside the friction fixes. The owner reads
this card, so write it in plain language: each option's label names the change
by what the owner or an agent will notice, never by a tool, function, file or field
name; its description says what changes, its effect, and its proposal ID(s). The context says that selecting approves an
option and that a note can decline one or ask about it. Keep the rest for a
later week, ordered by value.

With two or more options, always build a visual guide as a Pages page
(`pages.md`): one numbered section per option, matching the card, each with
the evidence, what changes, your recommendation, and a screenshot when the
change is visible. Keep one page titled "Reflection proposals" and publish
each week as a new version of it. Link it in your closing message, which sits
above the card. Skip the Pages notification: the card's notification covers
it.

When nothing is worth asking this week, withdraw an open `weekly-proposals`
request with the reason, and end with one line.

### 5.5 When the owner answers

Their answer resumes this chat. For each selected option, record `approved`
with the answer as the reference, then re-verify the problem, implement the
fix at the layer that owns it (following that layer's skill, for example
`mobius-development.md` or the building-apps skills), and record
`implemented` and, only with real evidence, `activated` and `verified`.
Ask separately, with an `owner_input` restart or approval request, before any
restart or public action; selecting an option approves the change, not those.
A note that declines an option is recorded as `declined`. Options left
unselected, or **None of these for now**, are not declined: record nothing,
and they stay undecided.
