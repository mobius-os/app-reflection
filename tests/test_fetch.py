"""The weekly job opens a Reflection chat only when friction is pending, and
hands the weekly proposals digest to its one visible chat when it is due."""

from __future__ import annotations

from datetime import date, timedelta
import json
import os
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

FETCH = Path(__file__).resolve().parents[1] / "fetch.sh"


@pytest.fixture
def api():
  """A stub API: /start answers as the platform does (``reused`` once a
  scope's chat exists); ``failing`` paths answer 503. ``GET /api/app-chats``
  lists ``app_chats``, the app's own chats; ``requests`` records only POSTs."""
  requests = []
  scopes = {}
  failing = set()
  app_chats = []
  reads = []

  class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
      reads.append((self.path, self.headers["Authorization"]))
      if self.path in failing or self.path != "/api/app-chats":
        self.send_response(503 if self.path in failing else 404)
        self.end_headers()
        return
      self.send_response(200)
      self.end_headers()
      self.wfile.write(json.dumps(app_chats).encode())

    def do_POST(self):
      body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
      requests.append((self.path, self.headers["Authorization"], body))
      if self.path in failing:
        self.send_response(503)
        self.end_headers()
        return
      reply = {}
      if self.path == "/api/app-chats/start":
        outcome = "reused" if body["scope"] in scopes else "started"
        scopes.setdefault(body["scope"], f"chat-{len(scopes) + 1}")
        reply = {"chat_id": scopes[body["scope"]], "outcome": outcome, "response": None}
      self.send_response(200)
      self.end_headers()
      self.wfile.write(json.dumps(reply).encode())

    def log_message(self, *_args):
      pass

  server = HTTPServer(("127.0.0.1", 0), Handler)
  threading.Thread(target=server.serve_forever, daemon=True).start()
  stub = _Stub((f"http://127.0.0.1:{server.server_port}", requests))
  stub.scopes, stub.failing, stub.app_chats, stub.reads = scopes, failing, app_chats, reads
  yield stub
  server.shutdown()


class _Stub(tuple):
  """``(base_url, requests)``, plus the stub's ``scopes``, ``failing``,
  ``app_chats`` and ``reads``."""


def _run(tmp_path, base_url):
  return subprocess.run(
    ["bash", str(FETCH), "7"],
    env={**os.environ, "DATA_DIR": str(tmp_path), "API_BASE_URL": base_url,
         "APP_TOKEN": "app-token", "POLL_SECS": "0",
         "INVESTIGATION_WAIT_SECS": "2"},
    capture_output=True, text=True, check=False,
  )


def test_no_pending_friction_starts_nothing(tmp_path, api):
  base_url, requests = api
  (tmp_path / "apps" / "7").mkdir(parents=True)

  assert _run(tmp_path, base_url).returncode == 0
  assert requests == []


def test_pending_friction_opens_one_chat_per_run(tmp_path, api):
  base_url, requests = api
  storage = tmp_path / "apps" / "7"
  storage.mkdir(parents=True)
  (storage / "friction.jsonl").write_text(
    json.dumps({"id": "a", "friction": "x"}) + "\n"
    + json.dumps({"id": "b", "friction": "y"}) + "\n"
  )
  (storage / "outcomes.jsonl").write_text(
    json.dumps({"friction_id": "a", "outcome": "explained"}) + "\n"
  )

  result = _run(tmp_path, base_url)

  assert result.returncode == 0, result.stderr
  ((path, auth, body),) = requests
  assert path == "/api/app-chats/start"
  assert auth == "Bearer app-token"
  assert body["scope"].startswith("run-")
  assert body["title"].startswith("Reflection — ")
  assert "owner_visible" not in body  # runs live in the app, not the chat list
  assert "provider" not in body and "model" not in body
  assert body["content"].startswith("Friction entries waiting for an outcome: 1.")
  assert "`reflection` skill" in body["content"]


def test_a_reportless_prior_outcome_is_retried_by_the_next_run(tmp_path, api):
  base_url, requests = api
  storage = tmp_path / "apps" / "7"
  storage.mkdir(parents=True)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")
  (storage / "outcomes.jsonl").write_text(json.dumps({
    "friction_id": "a", "outcome": "asked", "run": "interrupted-run",
  }) + "\n")

  assert _run(tmp_path, base_url).returncode == 0
  assert len(requests) == 1
  assert requests[0][2]["content"].startswith("Friction entries waiting for an outcome: 1.")


def test_a_later_run_the_same_day_is_not_swallowed_by_an_earlier_one(tmp_path, api):
  base_url, requests = api
  storage = tmp_path / "apps" / "7"
  storage.mkdir(parents=True)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")

  _run(tmp_path, base_url)
  time.sleep(1.1)
  _run(tmp_path, base_url)

  first, second = (body["scope"] for _path, _auth, body in requests)
  assert first != second


def test_the_owners_chosen_agent_runs_the_chat(tmp_path, api):
  base_url, requests = api
  storage = tmp_path / "apps" / "7"
  storage.mkdir(parents=True)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")
  (storage / "settings.json").write_text(json.dumps({"provider": "codex", "model": "gpt-5.6-sol"}))

  _run(tmp_path, base_url)

  ((_path, _auth, body),) = requests
  assert (body["provider"], body["model"]) == ("codex", "gpt-5.6-sol")


# The weekly proposals digest.

def _storage(tmp_path):
  storage = tmp_path / "apps" / "7"
  storage.mkdir(parents=True, exist_ok=True)
  return storage


def _undecided_proposal(storage, proposal_id="p1"):
  with (storage / "outcomes.jsonl").open("a") as handle:
    handle.write(json.dumps({"kind": "proposal", "friction_id": proposal_id, "outcome": "asked",
                             "reference": "chats a, b", "note": "Build a skill."}) + "\n")


def _last_digest(storage, days_ago):
  (storage / "digest.json").write_text(json.dumps({
    "last_digest": (date.today() - timedelta(days=days_ago)).isoformat()}))


def _digest_posts(requests):
  return [(path, body) for path, _auth, body in requests
          if body.get("scope") == "proposals" or path.startswith("/api/chats/")]


def test_a_due_digest_opens_the_owner_visible_proposals_chat(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)

  result = _run(tmp_path, base_url)

  assert result.returncode == 0, result.stderr
  ((path, body),) = _digest_posts(requests)
  assert path == "/api/app-chats/start"
  assert body["owner_visible"] is True
  assert body["title"] == "Reflection proposals"
  assert body["cid"] == f"reflection-digest-{date.today().isoformat()}"
  assert "Proposals waiting for your decision: 1" in body["content"]
  assert "section 5" in body["content"]
  assert json.loads((storage / "digest.json").read_text())["last_digest"] == date.today().isoformat()


def test_later_weeks_post_a_new_turn_into_the_same_proposals_chat(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  api.scopes["proposals"] = "chat-proposals"  # Created by an earlier week.

  assert _run(tmp_path, base_url).returncode == 0

  (start, message) = _digest_posts(requests)
  assert start[0] == "/api/app-chats/start"
  assert message[0] == "/api/chats/chat-proposals/messages"
  assert message[1] == {"content": start[1]["content"], "cid": start[1]["cid"]}


@pytest.mark.parametrize("days_ago, posts", [(4, 0), (5, 1), (7, 1), (19, 1)])
def test_the_digest_waits_a_week_and_a_missed_week_catches_up(tmp_path, api, days_ago, posts):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  _last_digest(storage, days_ago)

  assert _run(tmp_path, base_url).returncode == 0

  assert len(_digest_posts(requests)) == posts


def test_an_overdue_digest_with_nothing_to_bring_starts_nothing(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _last_digest(storage, 30)

  assert _run(tmp_path, base_url).returncode == 0
  assert requests == []


def test_changed_chat_notes_alone_make_the_digest_due(tmp_path, api):
  base_url, requests = api
  _storage(tmp_path)
  note = tmp_path / "shared" / "memory" / "chats" / "c1" / "index.md"
  note.parent.mkdir(parents=True)
  note.write_text("## Summary\nSame steps by hand again.\n")

  assert _run(tmp_path, base_url).returncode == 0

  ((_path, body),) = _digest_posts(requests)
  assert "chat notes changed since the last review: 1" in body["content"]


def test_reflections_own_chat_notes_do_not_make_the_digest_due(tmp_path, api):
  # The digest chat checkpoints its own note; that must not schedule the next one.
  base_url, requests = api
  _storage(tmp_path)
  note = tmp_path / "shared" / "memory" / "chats" / "chat-proposals" / "index.md"
  note.parent.mkdir(parents=True)
  note.write_text("## Summary\nLast week's digest.\n")
  api.app_chats.append({"id": "chat-proposals", "created_by_app_id": 7, "scope": "proposals"})

  assert _run(tmp_path, base_url).returncode == 0
  assert requests == []
  assert api.reads == [("/api/app-chats", "Bearer app-token")]


def test_approved_unfinished_work_alone_makes_the_digest_due(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  with (storage / "outcomes.jsonl").open("a") as handle:
    handle.write(json.dumps({"kind": "proposal_event", "proposal_id": "p1", "stage": "approved",
                             "reference": "chat:card", "note": "Approved."}) + "\n")

  assert _run(tmp_path, base_url).returncode == 0

  ((_path, body),) = _digest_posts(requests)
  assert "decision: 0; approved but not yet implemented: 1;" in body["content"]


def test_an_unreadable_own_chat_list_retries_the_digest_next_run(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  api.failing.add("/api/app-chats")

  assert _run(tmp_path, base_url).returncode != 0
  assert _digest_posts(requests) == []
  assert not (storage / "digest.json").exists()


def test_a_failed_digest_post_is_retried_and_costs_the_investigation_nothing(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")
  api.scopes["proposals"] = "chat-proposals"
  api.failing.add("/api/chats/chat-proposals/messages")

  result = _run(tmp_path, base_url)

  assert result.returncode != 0
  assert any(body.get("scope", "").startswith("run-") for _path, _auth, body in requests)
  assert not (storage / "digest.json").exists()  # Not recorded, so the next run retries.
  api.failing.clear()
  assert _run(tmp_path, base_url).returncode == 0
  assert json.loads((storage / "digest.json").read_text())["last_digest"] == date.today().isoformat()


def test_the_card_waits_until_the_investigation_has_finished(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")
  api.app_chats.append({"id": "chat-1", "running": True})
  started = time.monotonic()

  assert _run(tmp_path, base_url).returncode == 0

  # Still running until the bounded wait ends; the card is then sent anyway.
  assert time.monotonic() - started >= 1
  assert [body["scope"][:3] for _path, _auth, body in requests] == ["run", "pro"]


def test_a_published_report_ends_the_wait_even_if_the_chat_list_fails(tmp_path, api):
  base_url, requests = api
  storage = _storage(tmp_path)
  _undecided_proposal(storage)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")
  (storage / "reports").mkdir()
  (storage / "reports" / "chat-1.md").write_text("# Done\n")
  api.failing.add("/api/app-chats")

  _run(tmp_path, base_url)

  # The wait ends on the report; the digest then reports the unreadable list.
  assert [body["scope"][:3] for _path, _auth, body in requests] == ["run"]


def test_an_unreadable_chat_list_does_not_end_the_wait(tmp_path, api):
  base_url, _requests = api
  storage = _storage(tmp_path)
  (storage / "friction.jsonl").write_text(json.dumps({"id": "a", "friction": "x"}) + "\n")
  api.failing.add("/api/app-chats")
  started = time.monotonic()

  _run(tmp_path, base_url)

  assert time.monotonic() - started >= 1


def test_a_proposal_idle_for_four_weeks_lapses_instead_of_opening_the_digest(tmp_path, api):
  base_url, requests = api
  storage = tmp_path / "apps" / "7"
  storage.mkdir(parents=True)
  (storage / "outcomes.jsonl").write_text(json.dumps({
    "kind": "proposal", "friction_id": "skill-x", "outcome": "asked", "reference": "chat c1",
    "note": "First.", "at": f"{date.today() - timedelta(days=40)}T06:00:00+00:00"}) + "\n")

  result = _run(tmp_path, base_url)

  assert result.returncode == 0, result.stderr
  assert requests == []
  assert json.loads((storage / "outcomes.jsonl").read_text().splitlines()[-1])["stage"] == "lapsed"
