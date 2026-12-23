"""When the weekly digest is due, and where its chat-notes review resumes."""

from __future__ import annotations

from datetime import date, timedelta
import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import digest  # noqa: E402

TODAY = date(2026, 11, 28)
# No chat in these fixtures is the app's own unless a test says so.
EVERY_CHAT = digest.owner_chat_filter(app_chats=[])


@pytest.fixture(autouse=True)
def _no_real_notes(tmp_path, monkeypatch):
  # `notes_reviewed` scans the notes directory; never the real one.
  monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))


def _note(notes_dir, chat_id, days_before_today):
  note = notes_dir / chat_id / "index.md"
  note.parent.mkdir(parents=True, exist_ok=True)
  note.write_text("## Summary\nx\n")
  at = (digest.datetime.combine(TODAY, digest.datetime.min.time(), digest.UTC)
        - timedelta(days=days_before_today)).timestamp()
  os.utime(note, (at, at))
  return note


def _listed(storage, notes_dir, today, is_owner_chat=EVERY_CHAT):
  return digest.notes(storage, notes_dir, is_owner_chat, today)["notes"]


def _undecided(storage):
  with (storage / "outcomes.jsonl").open("a") as handle:
    handle.write(json.dumps({"kind": "proposal", "friction_id": "p", "outcome": "asked",
                             "reference": "c1", "note": "n"}) + "\n")


@pytest.mark.parametrize("last, due", [
  (None, True), (TODAY - timedelta(days=4), False),
  (TODAY - timedelta(days=5), True),
  (TODAY - timedelta(days=7), True), (TODAY - timedelta(days=40), True),
])
def test_digest_is_due_a_week_after_the_last_one_and_catches_up_after_a_gap(tmp_path, last, due):
  _undecided(tmp_path)
  if last:
    (tmp_path / "digest.json").write_text(json.dumps({"last_digest": last.isoformat()}))
  assert digest.due(tmp_path, TODAY, tmp_path / "notes", EVERY_CHAT)["due"] is due


def test_the_week_counts_calendar_days_so_a_slightly_earlier_run_is_not_skipped(tmp_path):
  # Runs start at the same wall time but a few seconds apart;
  # counting dates rather than elapsed seconds keeps the weekly day stable.
  _undecided(tmp_path)
  digest.started(tmp_path, TODAY - timedelta(days=7))
  assert digest.due(tmp_path, TODAY, tmp_path / "notes", EVERY_CHAT)["due"] is True


def test_an_unreadable_last_date_does_not_silence_the_digest(tmp_path):
  _undecided(tmp_path)
  (tmp_path / "digest.json").write_text(json.dumps({"last_digest": "soon"}))
  assert digest.due(tmp_path, TODAY, tmp_path / "notes", EVERY_CHAT)["due"] is True


def test_nothing_to_bring_means_no_digest(tmp_path):
  assert digest.due(tmp_path, TODAY, tmp_path / "notes", EVERY_CHAT) == {
    "due": False, "undecided": 0, "approved_unfinished": 0, "notes_waiting": 0,
    "last_digest": None}


def test_the_first_review_looks_back_one_week_and_is_pinned_when_started(tmp_path):
  notes_dir = tmp_path / "notes"
  _note(notes_dir, "old", 9)
  _note(notes_dir, "recent", 2)
  assert [n["chat_id"] for n in _listed(tmp_path, notes_dir, TODAY)] == ["recent"]
  digest.started(tmp_path, TODAY)
  # A later day does not slide the window forward past unreviewed notes.
  later = TODAY + timedelta(days=5)
  assert [n["chat_id"] for n in _listed(tmp_path, notes_dir, later)] == ["recent"]


def test_review_resumes_after_the_last_note_read_oldest_change_first(tmp_path):
  notes_dir = tmp_path / "notes"
  for chat_id, days in (("c", 1), ("a", 3), ("b", 3), ("d", 5)):
    _note(notes_dir, chat_id, days)
  digest.started(tmp_path, TODAY)
  listed = _listed(tmp_path, notes_dir, TODAY)
  assert [n["chat_id"] for n in listed] == ["d", "a", "b", "c"]
  # Stopped after "a": "b" shares its modification time and is not lost.
  digest.notes_reviewed(tmp_path, listed[1]["modified"], "a")
  assert [n["chat_id"] for n in _listed(tmp_path, notes_dir, TODAY)] == ["b", "c"]


def test_the_review_cursor_never_moves_backwards(tmp_path):
  notes_dir = tmp_path / "notes"
  _note(notes_dir, "a", 3)
  _note(notes_dir, "b", 1)
  digest.started(tmp_path, TODAY)
  listed = _listed(tmp_path, notes_dir, TODAY)
  digest.notes_reviewed(tmp_path, listed[1]["modified"], "b")
  digest.notes_reviewed(tmp_path, listed[0]["modified"], "a")
  assert _listed(tmp_path, notes_dir, TODAY) == []


def test_a_note_changed_after_review_comes_back(tmp_path):
  notes_dir = tmp_path / "notes"
  note = _note(notes_dir, "a", 3)
  digest.started(tmp_path, TODAY)
  [listed] = _listed(tmp_path, notes_dir, TODAY)
  digest.notes_reviewed(tmp_path, listed["modified"], "a")
  os.utime(note, None)  # The chat continued and its note was rewritten.
  assert [n["chat_id"] for n in _listed(tmp_path, notes_dir, TODAY)] == ["a"]


def test_notes_reviewed_rejects_a_value_not_printed_by_notes(tmp_path):
  with pytest.raises(ValueError, match="printed by `notes`"):
    digest.notes_reviewed(tmp_path, "last tuesday", "a")
  assert not (tmp_path / "digest.json").exists()


def test_started_keeps_the_review_cursor_it_already_has(tmp_path):
  notes_dir = tmp_path / "notes"
  _note(notes_dir, "a", 3)
  digest.started(tmp_path, TODAY - timedelta(days=7))
  [listed] = _listed(tmp_path, notes_dir, TODAY)
  digest.notes_reviewed(tmp_path, listed["modified"], "a")
  state = digest.started(tmp_path, TODAY)
  assert state["last_digest"] == TODAY.isoformat()
  assert state["notes_reviewed_through"] == {"modified": listed["modified"], "chat_id": "a"}


# Only owner work counts: the platform's chat metadata, never a title, decides.

def _approved_unverified(storage):
  _undecided(storage)
  with (storage / "outcomes.jsonl").open("a") as handle:
    handle.write(json.dumps({"kind": "proposal_event", "proposal_id": "p", "stage": "approved",
                             "reference": "chat:card", "note": "Approved on the card."}) + "\n")


def test_a_quiet_installation_with_only_reflection_checkpoints_is_not_due(tmp_path):
  # Reflection's digest and run chats checkpoint their own notes; counting
  # them would make every digest schedule the next one.
  notes_dir = tmp_path / "notes"
  _note(notes_dir, "proposals-chat", 1)
  _note(notes_dir, "run-chat", 2)
  own = [{"id": "proposals-chat", "created_by_app_id": 56, "owner_visible": True},
         {"id": "run-chat", "created_by_app_id": 56}]
  assert digest.due(tmp_path, TODAY, notes_dir, digest.owner_chat_filter(app_chats=own)) == {
    "due": False, "undecided": 0, "approved_unfinished": 0, "notes_waiting": 0,
    "last_digest": None}


def test_the_owner_chat_list_counts_only_owner_created_chats(tmp_path):
  notes_dir = tmp_path / "notes"
  for chat_id in ("owner", "proposals-chat", "helper"):
    _note(notes_dir, chat_id, 1)
  # GET /api/chats omits hidden helper chats; an owner-visible app chat is
  # listed but carries its creating app.
  owner_list = [{"id": "owner", "created_by_app_id": None},
                {"id": "proposals-chat", "created_by_app_id": 56}]
  is_owner_chat = digest.owner_chat_filter(owner_chats=owner_list)
  assert [n["chat_id"] for n in _listed(tmp_path, notes_dir, TODAY, is_owner_chat)] == ["owner"]
  assert digest.due(tmp_path, TODAY, notes_dir, is_owner_chat)["notes_waiting"] == 1


def test_the_review_cursor_passes_notes_that_are_not_owner_work(tmp_path):
  # A helper's note changed after the last owner note must not keep the
  # digest due every week once the review has passed it.
  notes_dir = tmp_path / "notes"
  _note(notes_dir, "early-helper", 4)
  _note(notes_dir, "owner", 3)
  _note(notes_dir, "late-helper", 2)
  is_owner_chat = digest.owner_chat_filter(owner_chats=[{"id": "owner"}])
  digest.started(tmp_path, TODAY)
  listing = digest.notes(tmp_path, notes_dir, is_owner_chat, TODAY)
  [owner] = listing["notes"]
  assert owner["through"]["chat_id"] == "late-helper" == listing["through"]["chat_id"]
  digest.notes_reviewed(tmp_path, owner["through"]["modified"], owner["through"]["chat_id"])
  assert digest.notes(tmp_path, notes_dir, EVERY_CHAT, TODAY) == {"notes": [], "through": None}


def test_only_skipped_notes_still_give_a_position_to_record(tmp_path):
  notes_dir = tmp_path / "notes"
  _note(notes_dir, "helper", 1)
  listing = digest.notes(tmp_path, notes_dir, digest.owner_chat_filter(owner_chats=[]), TODAY)
  assert listing["notes"] == [] and listing["through"]["chat_id"] == "helper"


def test_approved_unverified_work_makes_the_digest_due_without_notes(tmp_path):
  # An approved implementation that was interrupted is finished by the next
  # digest (section 5.1), so it is something to bring even when nothing else is.
  _approved_unverified(tmp_path)
  assert digest.due(tmp_path, TODAY, tmp_path / "notes", EVERY_CHAT) == {
    "due": True, "undecided": 0, "approved_unfinished": 1, "notes_waiting": 0,
    "last_digest": None}


def test_the_cli_requires_an_authoritative_chat_list(tmp_path, capsys):
  with pytest.raises(SystemExit) as exit:
    digest.main(["digest.py", "due", str(tmp_path), TODAY.isoformat()])
  assert exit.value.code == 2
  chats = tmp_path / "app-chats.json"
  chats.write_text(json.dumps([{"id": "mine", "created_by_app_id": 56}]))
  _note(tmp_path / "notes", "mine", 1)
  assert digest.main(["digest.py", "due", str(tmp_path), TODAY.isoformat(),
                      "--app-chats", str(chats), "--notes-dir", str(tmp_path / "notes")]) == 0
  assert json.loads(capsys.readouterr().out)["notes_waiting"] == 0


def test_owner_roster_reads_every_recents_and_archived_page():
  pages = {
    "/api/chats?limit=200": ([{"id": "a"}, {"id": "b"}], "c1|x"),
    "/api/chats?limit=200&cursor=c1%7Cx": ([{"id": "c"}], None),
    "/api/chats?limit=200&archived=true": ([{"id": "d"}, {"id": "a"}], "c2"),
    "/api/chats?limit=200&archived=true&cursor=c2": ([{"id": "e"}], None),
  }
  roster = digest._drawer_pages(lambda path: pages[path])
  assert sorted(chat["id"] for chat in roster) == ["a", "b", "c", "d", "e"]


def _grow(note, extra):
  note.write_text(note.read_text() + extra)


def _note_with_digest(notes_dir, chat_id, days, entries):
  note = _note(notes_dir, chat_id, days)
  note.write_text("## Summary\nx\n\n## Digest\n" + "".join(entries))
  at = (digest.datetime.combine(TODAY, digest.datetime.min.time(), digest.UTC)
        - timedelta(days=days)).timestamp()
  os.utime(note, (at, at))
  return note


def test_a_reviewed_note_is_read_again_only_from_what_was_added(tmp_path):
  notes_dir = tmp_path / "notes"
  note = _note_with_digest(notes_dir, "a", 3, ["First entry.\n"])
  digest.started(tmp_path, TODAY - timedelta(days=7))
  [listed] = _listed(tmp_path, notes_dir, TODAY)
  assert listed["digest_from"] == 0
  digest.notes_reviewed(tmp_path, listed["modified"], "a", notes_dir)

  _grow(note, "Second entry.\n")
  [again] = _listed(tmp_path, notes_dir, TODAY)

  assert again["new_digest_chars"] == len("Second entry.\n")
  shown = digest.read_note(tmp_path, "a", notes_dir)
  assert "Second entry." in shown and "First entry." not in shown
  assert shown.startswith("## Summary")  # The summary is always shown whole.


def test_a_rewritten_digest_is_read_from_the_start(tmp_path):
  notes_dir = tmp_path / "notes"
  note = _note_with_digest(notes_dir, "a", 3, ["First entry.\n"])
  digest.started(tmp_path, TODAY - timedelta(days=7))
  [listed] = _listed(tmp_path, notes_dir, TODAY)
  digest.notes_reviewed(tmp_path, listed["modified"], "a", notes_dir)

  note.write_text("## Summary\nx\n\n## Digest\nA different first entry.\nSecond.\n")
  os.utime(note, None)

  [again] = _listed(tmp_path, notes_dir, TODAY)
  assert again["digest_from"] == 0
  assert "A different first entry." in digest.read_note(tmp_path, "a", notes_dir)


def test_a_damaged_note_does_not_stop_the_digest(tmp_path):
  notes_dir = tmp_path / "notes"
  note = _note_with_digest(notes_dir, "a", 3, ["First entry.\n"])
  note.write_bytes(note.read_bytes() + b"\xff\n")
  assert [listed["chat_id"] for listed in _listed(tmp_path, notes_dir, TODAY)] == ["a"]


def test_sections_after_the_digest_do_not_make_reviewed_entries_new_again(tmp_path):
  # The platform inserts each entry before a note's trailing sections.
  def layout(*entries):
    return ("---\ntype: chat\n---\n\n## Summary\n\nMentions ## Digest in passing.\n\n"
            "## Digest\n\n" + "\n\n".join(entries)
            + "\n\n## Facts & intent\n\nA fact.\n\n## Related\n\nA link.\n")
  first, second = "### 2026-11-24 10:00 UTC\n\nFirst entry.", "### 2026-11-27 10:00 UTC\n\nSecond entry."
  notes_dir = tmp_path / "notes"
  note = _note(notes_dir, "a", 3)
  note.write_text(layout(first))
  digest.started(tmp_path, TODAY - timedelta(days=7))
  [listed] = _listed(tmp_path, notes_dir, TODAY)
  digest.notes_reviewed(tmp_path, listed["modified"], "a", notes_dir)

  note.write_text(layout(first, second))

  assert _listed(tmp_path, notes_dir, TODAY)[0]["digest_from"] > 0
  shown = digest.read_note(tmp_path, "a", notes_dir)
  assert "Second entry." in shown and "First entry." not in shown
  assert "in passing." in shown and "A fact." in shown and "A link." in shown
