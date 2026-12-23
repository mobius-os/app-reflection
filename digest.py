#!/usr/bin/env python3
"""When the weekly proposals digest is due, and where its notes review resumes.

``digest.json`` in app storage keeps two independent cursors:

- ``last_digest``: the local date the job last handed the weekly digest
  to the proposals chat. The digest is due again on any run at least five
  days later, so a missed week catches up on the next run.
- ``notes_reviewed_through``: the last continuity note the digest finished
  reading or skipped as not owner work, as ``{"modified", "chat_id"}``. Notes
  are reviewed oldest change first and the agent advances this only past
  notes it actually read, so an interrupted review resumes where it stopped
  rather than at "the last N".

Only owner work counts. A chat an app created (Reflection's own runs and
proposals chat, other apps' background chats) or a delegated helper chat is
not owner work, and the platform's chat metadata, not a title, says which is
which. Each caller passes the authoritative list it can read:

- ``--owner-chats FILE``: the owner's chat list (``GET /api/chats``, an owner
  or admin agent call). It already omits delegated helpers and hidden app
  chats; entries with a ``created_by_app_id`` are owner-visible app chats.
  Exact: only listed owner chats count.
- ``--app-chats FILE``: this app's own chats (``GET /api/app-chats``, all an
  app token may read). The job uses it to drop Reflection's own chats,
  including the helpers its agents start. Other apps' chats and helpers of
  owner chats cannot be told apart with an app token, so this view may
  over-count; the digest chat's exact view is what the review reads.

  digest.py due <storage-dir> <today> (--owner-chats F | --app-chats F) [--notes-dir D]
      Print {"due", "undecided", "approved_unfinished", "notes_waiting",
      "last_digest"} as JSON.
  digest.py started <storage-dir> <today>
      Record that today's digest was handed to the proposals chat.
  digest.py notes <storage-dir> (--owner-chats F | --app-chats F) [--notes-dir D]
      Print {"notes", "through"}: the owner-chat notes changed after the
      cursor, oldest first, each with the `through` position to record once
      it is read; the top-level `through` covers every listed and skipped note.
  digest.py read <storage-dir> <chat-id> [--notes-dir D]
      Print a note without the digest entries read at its last review
      (`digest_from` in `notes` says where the newer ones start).
  digest.py notes-reviewed <storage-dir> <modified> <chat-id> [--notes-dir D]
      Advance the cursor to a `through` position from `notes` (never backwards)
      and remember how much of each passed note's digest was read.
"""

from __future__ import annotations

from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
import argparse
from collections.abc import Callable
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.parse

import friction_queue

DIGEST_INTERVAL = timedelta(days=7)
# Shorter than the interval, so a late or manual run does not skip next week's.
DIGEST_MIN_GAP = timedelta(days=5)
STATE = "digest.json"


def default_notes_dir() -> Path:
  return Path(os.environ.get("DATA_DIR", "/data")) / "shared" / "memory" / "chats"


@contextmanager
def _locked_state(storage: Path):
  """Read-modify-write ``digest.json`` under one lock; the job and the digest
  chat both write it."""
  storage.mkdir(parents=True, exist_ok=True)
  with (storage / ".digest.lock").open("a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    state = _read_state(storage)
    yield state
    descriptor, temporary = tempfile.mkstemp(prefix=".digest.", dir=storage)
    try:
      with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(state, handle, ensure_ascii=False, indent=1)
        handle.flush()
        os.fsync(handle.fileno())
      os.replace(temporary, storage / STATE)
    finally:
      if os.path.exists(temporary):
        os.unlink(temporary)


def _read_state(storage: Path) -> dict:
  try:
    state = json.loads((storage / STATE).read_text(encoding="utf-8"))
  except (OSError, ValueError):
    return {}
  return state if isinstance(state, dict) else {}


def _cursor(state: dict, today: date) -> tuple[str, str]:
  """Before any review, the first digest looks back one week."""
  through = state.get("notes_reviewed_through")
  if isinstance(through, dict) and isinstance(through.get("modified"), str):
    return through["modified"], str(through.get("chat_id") or "")
  start = datetime.combine(today - DIGEST_INTERVAL, datetime.min.time(), UTC)
  return _iso(start.timestamp()), ""


def _iso(timestamp: float) -> str:
  # Fixed width, so cursor comparisons are plain string comparisons.
  return datetime.fromtimestamp(timestamp, UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


# The platform's note layout (chat_continuity.py): Summary, Digest, then these.
_DIGEST_START = re.compile(r"^## Digest[ \t]*$", re.MULTILINE)
_DIGEST_END = re.compile(r"^## (?:Facts & intent|Related)[ \t]*$", re.MULTILINE)


def _read_note(note: Path) -> tuple[str, str, str]:
  """A note's text before its `## Digest`, that section, and the text after it.

  Only the Digest is appended to and never rewritten, so only it can be read
  from where the last review stopped."""
  # A damaged byte in one note must not stop the digest for every chat.
  text = note.read_text(encoding="utf-8", errors="replace")
  start = _DIGEST_START.search(text)
  if not start:
    return text, "", ""
  end = _DIGEST_END.search(text, start.end())
  stop = end.start() if end else len(text)
  return text[:start.start()], text[start.start():stop], text[stop:]


def _digest_from(state: dict, chat_id: str, digest: str) -> int:
  """Where the unreviewed part of a note's digest starts: after what was read
  last time, provided that part is still unchanged; otherwise the whole digest."""
  seen = (state.get("notes_read") or {}).get(chat_id)
  if (isinstance(seen, dict) and isinstance(seen.get("chars"), int)
      and 0 < seen["chars"] <= len(digest)
      and hashlib.sha256(digest[:seen["chars"]].encode()).hexdigest() == seen.get("sha")):
    return seen["chars"]
  return 0


OwnerChat = Callable[[str], bool]


def owner_chat_filter(*, owner_chats: list[dict] | None = None,
                      app_chats: list[dict] | None = None) -> OwnerChat:
  """Whether a chat id is owner work, from one authoritative chat list."""
  if owner_chats is not None:
    owned = {chat["id"] for chat in owner_chats
             if isinstance(chat, dict) and chat.get("created_by_app_id") is None}
    return owned.__contains__
  if app_chats is not None:
    own = {chat["id"] for chat in app_chats if isinstance(chat, dict)}
    return lambda chat_id: chat_id not in own
  raise ValueError("an owner or app chat list is required")


def _position(note: dict) -> dict:
  return {"modified": note["modified"], "chat_id": note["chat_id"]}


def notes(storage: Path, notes_dir: Path, is_owner_chat: OwnerChat,
          today: date | None = None) -> dict:
  """Owner-chat notes changed after the cursor, oldest change first.

  A note that is not owner work is never listed, but the cursor still has to
  pass it, or one helper's note would keep the digest due every week. So each
  listed note's `through` reaches up to the next listed one, and the
  top-level `through` past every note, listed or skipped."""
  state = _read_state(storage)
  after = _cursor(state, today or date.today())
  changed = []
  try:
    entries = list(os.scandir(notes_dir))
  except FileNotFoundError:
    entries = []
  for entry in entries:
    note = Path(entry.path) / "index.md"
    try:
      modified = _iso(note.stat().st_mtime)
    except OSError:
      continue  # A chat directory without a note yet.
    if (modified, entry.name) > after:
      try:
        _before, digest, _after = _read_note(note)
      except OSError:
        digest = ""
      start = _digest_from(state, entry.name, digest)
      changed.append({"chat_id": entry.name, "modified": modified, "path": str(note),
                      "digest_from": start, "new_digest_chars": len(digest) - start})
  changed.sort(key=lambda note: (note["modified"], note["chat_id"]))
  listed = []
  for note in changed:
    if is_owner_chat(note["chat_id"]):
      listed.append({**note, "through": _position(note)})
    elif listed:
      listed[-1]["through"] = _position(note)
  return {"notes": listed, "through": _position(changed[-1]) if changed else None}


def due(storage: Path, today: date, notes_dir: Path, is_owner_chat: OwnerChat) -> dict:
  state = _read_state(storage)
  last = state.get("last_digest")
  try:
    elapsed = last is None or today - date.fromisoformat(last) >= DIGEST_MIN_GAP
  except (TypeError, ValueError):
    elapsed = True  # An unreadable date must not silence the digest forever.
  undecided = len(friction_queue.undecided(storage))
  # Approved work whose implementation was interrupted (section 5.1 finishes it).
  unfinished = len(friction_queue.approved_unfinished(storage))
  waiting = (len(notes(storage, notes_dir, is_owner_chat, today)["notes"])
             if elapsed else 0)
  return {"due": bool(elapsed and (undecided or unfinished or waiting)),
          "undecided": undecided, "approved_unfinished": unfinished,
          "notes_waiting": waiting, "last_digest": last}


def started(storage: Path, today: date) -> dict:
  with _locked_state(storage) as state:
    # Pin the first review window now, so it does not slide with later runs.
    if "notes_reviewed_through" not in state:
      modified, chat_id = _cursor(state, today)
      state["notes_reviewed_through"] = {"modified": modified, "chat_id": chat_id}
    state["last_digest"] = today.isoformat()
    return dict(state)


def notes_reviewed(storage: Path, modified: str, chat_id: str,
                   notes_dir: Path | None = None) -> dict:
  try:
    datetime.strptime(modified, "%Y-%m-%dT%H:%M:%S.%fZ")
  except ValueError as exc:
    raise ValueError("modified must be a `through` value printed by `notes`") from exc
  if not chat_id.strip():
    raise ValueError("chat_id is required")
  notes_dir = notes_dir or default_notes_dir()
  with _locked_state(storage) as state:
    current = _cursor(state, date.today())
    if (modified, chat_id) > current:
      # Remember how much of each passed note's digest was read, so the next
      # review starts at the entries added since.
      read = state.setdefault("notes_read", {})
      try:
        entries = list(os.scandir(notes_dir))
      except FileNotFoundError:
        entries = []
      for entry in entries:
        note = Path(entry.path) / "index.md"
        try:
          moment = _iso(note.stat().st_mtime)
          _before, digest, _after = _read_note(note)
        except OSError:
          continue
        if current < (moment, entry.name) <= (modified, chat_id):
          read[entry.name] = {"chars": len(digest),
                              "sha": hashlib.sha256(digest.encode()).hexdigest()}
      state["notes_reviewed_through"] = {"modified": modified, "chat_id": chat_id}
    return dict(state)


def read_note(storage: Path, chat_id: str, notes_dir: Path) -> str:
  """A note without the part of its digest that was already reviewed."""
  before, digest, after = _read_note(notes_dir / chat_id / "index.md")
  start = _digest_from(_read_state(storage), chat_id, digest)
  header = (f"(digest entries already reviewed up to character {start}; showing newer ones)\n"
            if start else "")
  return before + header + digest[start:] + after


def _drawer_pages(fetch: Callable[[str], tuple[list, str | None]]) -> list[dict]:
  """Every chat in the owner's drawer: all Recents pages, then all Archived.

  The drawer list is paged, and a chat missing from it would be skipped by the
  review cursor for good, so a partial roster is an error, never a result.
  `fetch(path)` returns one page and the next cursor, or None after the last.
  """
  roster: dict[str, dict] = {}
  for section in ("", "&archived=true"):
    cursor = None
    while True:
      path = f"/api/chats?limit=200{section}"
      if cursor:
        path += "&cursor=" + urllib.parse.quote(cursor, safe="")
      page, cursor = fetch(path)
      for chat in page:
        if isinstance(chat, dict) and isinstance(chat.get("id"), str):
          roster.setdefault(chat["id"], chat)
      if not cursor:
        break
  return list(roster.values())


def _mapi_page(path: str) -> tuple[list, str | None]:
  """One drawer page through `mapi`, which adds the owner's credentials."""
  with tempfile.TemporaryDirectory() as scratch:
    headers, body = Path(scratch, "headers"), Path(scratch, "body")
    subprocess.run(["mapi", "-sS", "-D", str(headers), "-o", str(body), path],
                   check=True, stdout=subprocess.DEVNULL)
    page = json.loads(body.read_text(encoding="utf-8"))
    cursor = None
    for line in headers.read_text(encoding="utf-8").splitlines():
      name, _, value = line.partition(":")
      if name.strip().lower() == "x-chat-list-next-cursor":
        cursor = value.strip() or None
  if not isinstance(page, list):
    raise ValueError(f"{path} did not return a list of chats")
  return page, cursor


def _chat_list(path: str) -> list[dict]:
  value = json.loads(Path(path).read_text(encoding="utf-8"))
  if not isinstance(value, list):
    raise ValueError(f"{path} is not a JSON array of chats")
  return value


def _parser() -> argparse.ArgumentParser:
  parser = argparse.ArgumentParser(prog="digest.py", description=__doc__,
                                   formatter_class=argparse.RawDescriptionHelpFormatter)
  commands = parser.add_subparsers(dest="command", required=True)

  def with_chat_filter(command):
    chats = command.add_mutually_exclusive_group(required=True)
    chats.add_argument("--owner-chats", type=_chat_list)
    chats.add_argument("--app-chats", type=_chat_list)
    command.add_argument("--notes-dir", type=Path, default=None)

  command = commands.add_parser("due")
  command.add_argument("storage", type=Path)
  command.add_argument("today", type=date.fromisoformat)
  with_chat_filter(command)
  command = commands.add_parser("started")
  command.add_argument("storage", type=Path)
  command.add_argument("today", type=date.fromisoformat)
  command = commands.add_parser("notes")
  command.add_argument("storage", type=Path)
  with_chat_filter(command)
  commands.add_parser("owner-chats")
  command = commands.add_parser("read")
  command.add_argument("storage", type=Path)
  command.add_argument("chat_id")
  command.add_argument("--notes-dir", type=Path, default=None)
  command = commands.add_parser("notes-reviewed")
  command.add_argument("storage", type=Path)
  command.add_argument("modified")
  command.add_argument("chat_id")
  command.add_argument("--notes-dir", type=Path, default=None)
  return parser


def main(argv: list[str]) -> int:
  args = _parser().parse_args(argv[1:])  # Usage errors exit 2.
  try:
    if args.command in ("due", "notes"):
      is_owner_chat = owner_chat_filter(owner_chats=args.owner_chats,
                                        app_chats=args.app_chats)
      notes_dir = args.notes_dir or default_notes_dir()
      result = (due(args.storage, args.today, notes_dir, is_owner_chat)
                if args.command == "due" else notes(args.storage, notes_dir, is_owner_chat))
    elif args.command == "owner-chats":
      result = _drawer_pages(_mapi_page)
    elif args.command == "read":
      print(read_note(args.storage, args.chat_id, args.notes_dir or default_notes_dir()))
      return 0
    elif args.command == "started":
      result = started(args.storage, args.today)
    else:
      result = notes_reviewed(args.storage, args.modified, args.chat_id, args.notes_dir)
  except (OSError, ValueError, subprocess.CalledProcessError) as exc:
    print(f"digest: {exc}", file=sys.stderr)
    return 1
  print(json.dumps(result, ensure_ascii=False, indent=1))
  return 0


if __name__ == "__main__":
  raise SystemExit(main(sys.argv))
