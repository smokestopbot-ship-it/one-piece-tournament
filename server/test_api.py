#!/usr/bin/env python3
"""Checks for the signup clipboard and the credit log."""

import json
import os
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import clipboard


class ClipboardTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        clipboard.configure(cls.tmp.name, "test-shop-key")
        clipboard.TRIES.clear()
        cls.httpd = clipboard.ThreadingHTTPServer(("127.0.0.1", 0), clipboard.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.thread.join(timeout=3)
        cls.tmp.cleanup()

    def base(self):
        return f"http://127.0.0.1:{self.port}"

    def request(self, path, method="GET", body=None, key=None, headers=None):
        if isinstance(body, dict) and path in ("/api/signup", "/api/player"):
            body = dict(body)
            if "phone" not in body:
                body["phone"] = "9545550199"
            if "email" not in body:
                body["email"] = "fan@example.com"
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base() + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if key is not None:
            req.add_header("Authorization", f"Bearer {key}")
        for name, value in (headers or {}).items():
            req.add_header(name, value)
        try:
            with urllib.request.urlopen(req) as res:
                raw = res.read().decode()
                return res.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as err:
            raw = err.read().decode()
            try:
                payload = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                payload = {"raw": raw}
            return err.code, payload

    def test_signup_stays_open_with_no_counter_word(self):
        self.request("/api/code", "POST", {"code": ""}, key="test-shop-key")
        status, payload = self.request("/api/signup", "POST", {"name": "Open Eddy"})
        self.assertEqual(status, 200)
        self.assertFalse(payload["already"])
        self.assertNotIn("word", json.dumps(payload).lower())
        _, desk = self.request("/api/desk", key="test-shop-key")
        for row in desk.get("waiting") or []:
            if row["name"] == "Open Eddy":
                self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")
        clipboard.STATE.get("phones", {}).pop("open eddy", None)
        clipboard.STATE.get("contacts", {}).pop("open eddy", None)

    def test_word_and_waiting_list(self):
        status, payload = self.request("/api/signup", "POST", {"name": "Nami"})
        self.assertEqual(status, 200)
        self.assertFalse(payload["already"])
        status, again = self.request("/api/signup", "POST", {"name": "nami", "code": "NOPE"})
        self.assertEqual(status, 200)
        self.assertTrue(again["already"])
        status, desk = self.request("/api/desk", key="test-shop-key")
        self.assertEqual(status, 200)
        self.assertNotIn("code", desk)
        self.assertTrue(desk["link"].startswith("http://"))
        self.assertTrue(desk["link"].endswith("/signup.html"))
        self.assertNotRegex(desk["link"], r"http://\d+\.\d+\.\d+\.\d+")
        self.assertFalse(clipboard.host_is_public("192.168.1.65"))
        self.assertTrue(clipboard.host_is_public("cup.example.com"))
        self.assertEqual([row["name"] for row in desk["waiting"]], ["Nami"])
        waiting_id = desk["waiting"][0]["id"]
        status, taken = self.request(f"/api/waiting/{waiting_id}/take", "POST", key="test-shop-key")
        self.assertEqual(taken["name"], "Nami")
        _, desk = self.request("/api/desk", key="test-shop-key")
        self.assertEqual(desk["waiting"], [])

    def test_desk_key_required(self):
        status, _ = self.request("/api/desk")
        self.assertEqual(status, 401)
        status, _ = self.request("/api/book", "PUT", {"players": [], "entries": [], "events": []}, key="nope")
        self.assertEqual(status, 401)

    def test_credit_log_keeps_every_line(self):
        first = {
            "players": [{"id": "p1", "name": "Tony", "createdAt": 1}],
            "entries": [{
                "id": "e1", "playerId": "p1", "cents": 1000, "kind": "prize",
                "note": "Grand Line Cup · 1st", "eventName": "Grand Line Cup",
                "eventId": "ev1", "at": 10
            }],
            "events": []
        }
        status, saved = self.request("/api/book", "PUT", first, key="test-shop-key")
        self.assertEqual(status, 200)
        self.assertEqual(saved["entries"][0]["cents"], 1000)
        second = {
            "players": [{"id": "p2", "name": "Robin", "createdAt": 2}],
            "entries": [{
                "id": "e2", "playerId": "p2", "cents": 500, "kind": "prize",
                "note": "Grand Line Cup · 2nd", "eventName": "Grand Line Cup",
                "eventId": "ev1", "at": 11
            }],
            "events": []
        }
        _, saved = self.request("/api/book", "PUT", second, key="test-shop-key")
        ids = {entry["id"] for entry in saved["entries"]}
        self.assertEqual(ids, {"e1", "e2"})
        voided = dict(second["entries"][0])
        # A later save that forgets Tony's line still keeps it.
        # A void on Robin's line stays voided even if an older save sends it open.
        voided["voided"] = True
        _, saved = self.request("/api/book", "PUT", {
            "players": [{"id": "p2", "name": "Robin", "createdAt": 2}],
            "entries": [voided],
            "events": []
        }, key="test-shop-key")
        by_id = {entry["id"]: entry for entry in saved["entries"]}
        self.assertTrue(by_id["e2"]["voided"])
        self.assertIn("e1", by_id)
        _, saved = self.request("/api/book", "PUT", {
            "players": [],
            "entries": [{
                "id": "e2", "playerId": "p2", "cents": 500, "kind": "prize",
                "note": "Grand Line Cup · 2nd", "eventName": "Grand Line Cup",
                "eventId": "ev1", "at": 11
            }],
            "events": []
        }, key="test-shop-key")
        by_id = {entry["id"]: entry for entry in saved["entries"]}
        self.assertTrue(by_id["e2"]["voided"])

    def test_finished_event_lets_the_same_phone_sign_up_again(self):
        clipboard.TRIES.clear()
        name = "Finished Fan"
        try:
            self.request("/api/code", "POST", {"code": "ship"}, key="test-shop-key")
            _, book_before = self.request("/api/book", key="test-shop-key")
            status, joined = self.request("/api/player", "POST", {"name": name, "code": "ship"})
            self.assertEqual(status, 200)
            token = joined["token"]
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk["waiting"]:
                if row["name"] == name:
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")
            event = self.seated_event()
            event["eventId"] = "ev-finished"
            event["phase"] = "complete"
            event["players"][0]["name"] = name
            event["rounds"][0]["pairings"][0]["result"] = "b"
            event["rounds"][0]["pairings"][0]["resultBy"] = "desk"
            event["championId"] = "p2"
            status, _ = self.replace_event(event)
            self.assertEqual(status, 200)
            status, table = self.player_call("/api/table", token=token)
            self.assertEqual(status, 200)
            self.assertEqual(table["status"], "idle")
            self.assertIsNone(table["table"])
            status, again = self.player_call("/api/player", "POST", {
                "name": name,
                "code": "ship",
                "phone": "(954) 555-0188",
                "email": "Finished@Example.com",
            }, token)
            self.assertEqual(status, 200)
            self.assertEqual(again["token"], token)
            self.assertEqual(again["status"], "waiting")
            _, desk = self.request("/api/desk", key="test-shop-key")
            row = next(item for item in desk["waiting"] if item["name"] == name)
            self.assertEqual(row["phone"], "9545550188")
            self.assertEqual(row["email"], "finished@example.com")
            status, table = self.player_call("/api/table", token=token)
            self.assertEqual(table["status"], "waiting")
            self.assertNotIn("email", table)
            _, event_now = self.request("/api/event", key="test-shop-key")
            self.assertEqual(event_now["event"]["phase"], "complete")
            self.assertEqual(event_now["event"]["eventId"], "ev-finished")
            self.assertIn(name, [player["name"] for player in event_now["event"]["players"]])
            _, book_after = self.request("/api/book", key="test-shop-key")
            self.assertEqual(book_after, book_before)
            status, blocked = self.request("/api/player", "POST", {"name": name, "code": "ship"})
            self.assertEqual(status, 409)
        finally:
            clipboard.TRIES.clear()
            clipboard.STATE.get("contacts", {}).pop(name.lower(), None)
            clipboard.STATE.get("phones", {}).pop(name.lower(), None)
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk.get("waiting") or []:
                if row["name"] == name:
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")

    def test_local_key_and_hidden_files(self):
        status, payload = self.request("/api/local-key")
        self.assertEqual(status, 200)
        self.assertEqual(payload["shopKey"], "test-shop-key")
        status, _ = self.request("/server/data/store.json")
        self.assertEqual(status, 404)
        status, page = self.request_text("/signup.html")
        self.assertEqual(status, 200)
        self.assertNotIn("Word on the counter", page)
        self.assertNotIn("app.js", page)
        self.assertIn("Phone number", page)
        self.assertIn("Email", page)
        self.assertIn('alt="Toxic Slabs"', page)
        self.assertIn("/img/logo.jpg", page)
        self.assertIn("marketingOptIn", page)
        self.assertIn('type="checkbox" />', page)
        self.assertNotRegex(page, r'id="marketingOptIn"[^>]*\schecked')
        self.assertIn('href="/privacy"', page)
        self.assertIn("widget.js?org=smoke-stop-miami", page)
        status, root = self.request_text("/")
        self.assertEqual(status, 200)
        self.assertIn("Join the list", root)
        self.assertNotIn("app.js", root)
        self.assertNotIn("Award", root)
        status, desk_page = self.request_text("/desk")
        self.assertEqual(status, 200)
        self.assertIn("/js/app.js", desk_page)
        self.assertNotIn("widget.js", desk_page)
        self.assertNotIn("Word on the counter", desk_page)
        status, missing = self.request_text("/index.html")
        self.assertEqual(status, 404)
        status, privacy = self.request_text("/privacy")
        self.assertEqual(status, 200)
        self.assertIn("info@toxicslabstcg.com", privacy)
        self.assertIn("widget.js?org=smoke-stop-miami", privacy)
        self.assertNotIn("app.js", privacy)
        status, kind, logo = self.request_bytes("/img/logo.jpg")
        self.assertEqual(status, 200)
        self.assertIn("image/jpeg", kind)
        self.assertTrue(logo.startswith(b"\xff\xd8"))

    def request_text(self, path):
        try:
            with urllib.request.urlopen(self.base() + path) as res:
                return res.status, res.read().decode()
        except urllib.error.HTTPError as err:
            return err.code, err.read().decode()

    def request_bytes(self, path):
        with urllib.request.urlopen(self.base() + path) as res:
            return res.status, res.headers.get("Content-Type") or "", res.read()

    def test_specials_list_keeps_only_the_checked_box(self):
        clipboard.TRIES.clear()
        off_name = "Opt Out Fan"
        on_name = "Opt In Fan"
        text_name = "Opt Text Fan"
        try:
            status, off = self.request("/api/player", "POST", {
                "name": off_name,
                "phone": "9545550101",
                "email": "off@example.com",
                "marketing_opt_in": False,
            })
            self.assertEqual(status, 200)
            self.assertNotIn("email", off)
            status, on = self.request("/api/player", "POST", {
                "name": on_name,
                "phone": "9545550102",
                "email": "On@Example.com",
                "marketing_opt_in": True,
            })
            self.assertEqual(status, 200)
            status, text = self.request("/api/player", "POST", {
                "name": text_name,
                "phone": "9545550103",
                "email": "text@example.com",
                "marketing_opt_in": "true",
            })
            self.assertEqual(status, 200)
            _, desk = self.request("/api/desk", key="test-shop-key")
            by_name = {row["name"]: row for row in desk["contacts"]}
            self.assertFalse(by_name[off_name]["marketing_opt_in"])
            self.assertIsInstance(by_name[off_name]["marketing_opt_in_at"], int)
            self.assertTrue(by_name[on_name]["marketing_opt_in"])
            self.assertIsInstance(by_name[on_name]["marketing_opt_in_at"], int)
            self.assertEqual(by_name[on_name]["email"], "on@example.com")
            self.assertFalse(by_name[text_name]["marketing_opt_in"])
            waiting = {row["name"]: row for row in desk["waiting"]}
            self.assertEqual(waiting[off_name]["phone"], "9545550101")
            self.assertEqual(waiting[off_name]["email"], "off@example.com")
            self.assertNotIn("marketing_opt_in", waiting[off_name])
        finally:
            clipboard.TRIES.clear()
            for name in (off_name, on_name, text_name):
                clipboard.STATE.get("contacts", {}).pop(name.lower(), None)
                clipboard.STATE.get("phones", {}).pop(name.lower(), None)
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk.get("waiting") or []:
                if row["name"] in (off_name, on_name, text_name):
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")

    def test_z_rate_limit(self):
        self.request("/api/code", "POST", {"code": "SHIP"}, key="test-shop-key")
        clipboard.TRIES.clear()
        last = 200
        for _ in range(9):
            last, payload = self.request("/api/signup", "POST", {"name": "Spam", "code": "NOPE"})
        self.assertEqual(last, 429)
        self.assertIn("minute", payload["error"].lower())

    def sample_event(self, result="a", result_at=10, event_id="ev1", second=None):
        second_result = "draw" if second is None else second
        return {
            "eventId": event_id,
            "eventName": "Grand Line Cup",
            "phase": "swiss",
            "players": [
                {"id": "a", "bookId": "ba", "name": "Nami", "wins": 1, "losses": 0, "draws": 0, "points": 3, "byes": 0, "omw": 0, "opponents": ["b"], "dropped": False},
                {"id": "b", "bookId": "bb", "name": "Robin", "wins": 0, "losses": 1, "draws": 0, "points": 0, "byes": 0, "omw": 0, "opponents": ["a"], "dropped": False},
            ],
            "rounds": [{
                "id": "r1",
                "kind": "swiss",
                "number": 1,
                "name": "Swiss Round 1",
                "pairings": [
                    {"id": "m1", "table": 1, "a": "a", "b": "b", "result": result, "bye": False, "resultAt": result_at},
                    {"id": "m2", "table": 2, "a": "a", "b": "b", "result": second_result, "bye": False, "resultAt": 5},
                ],
            }],
            "swissRounds": 3,
            "championId": None,
            "startedAt": 1,
            "prizes": {"places": [1000], "perWinCents": 0},
            "payout": None,
            "updatedAt": 100,
        }

    def replace_event(self, event):
        _, got = self.request("/api/event", key="test-shop-key")
        return self.request("/api/event", "PUT", {"baseRev": got["rev"], "event": event}, key="test-shop-key")

    def test_round_stays_on_the_server(self):
        status, _ = self.request("/api/event", "PUT", {"baseRev": 0, "event": self.sample_event(event_id="ev-round")})
        self.assertEqual(status, 401)
        status, saved = self.replace_event(self.sample_event(event_id="ev-round"))
        self.assertEqual(status, 200)
        self.assertEqual(saved["event"]["rounds"][0]["pairings"][0]["result"], "a")
        _, got = self.request("/api/event", key="test-shop-key")
        self.assertEqual(got["rev"], saved["rev"])
        self.assertEqual(got["event"]["eventId"], "ev-round")

    def test_newer_table_result_beats_an_old_screen(self):
        _, saved = self.replace_event(self.sample_event(event_id="ev-newer"))
        stale = self.sample_event(result="b", result_at=20, event_id="ev-newer")
        stale["rounds"][0]["pairings"][1]["result"] = None
        stale["rounds"][0]["pairings"][1]["resultAt"] = 0
        status, saved = self.request("/api/event", "PUT", {"baseRev": 0, "event": stale}, key="test-shop-key")
        self.assertEqual(status, 200)
        by_id = {match["id"]: match for match in saved["event"]["rounds"][0]["pairings"]}
        self.assertEqual(by_id["m1"]["result"], "b")
        self.assertEqual(by_id["m2"]["result"], "draw")
        older = self.sample_event(result=None, result_at=1, event_id="ev-newer")
        _, saved = self.request("/api/event", "PUT", {"baseRev": 0, "event": older}, key="test-shop-key")
        by_id = {match["id"]: match for match in saved["event"]["rounds"][0]["pairings"]}
        self.assertEqual(by_id["m1"]["result"], "b")
        current = self.sample_event(result=None, result_at=30, event_id="ev-newer")
        _, saved = self.request("/api/event", "PUT", {"baseRev": saved["rev"], "event": current}, key="test-shop-key")
        by_id = {match["id"]: match for match in saved["event"]["rounds"][0]["pairings"]}
        self.assertIsNone(by_id["m1"]["result"])

    def test_stale_new_tournament_does_not_erase_the_round(self):
        _, saved = self.replace_event(self.sample_event(event_id="ev-stale"))
        other = self.sample_event(event_id="ev-stale-new")
        other["phase"] = "setup"
        other["rounds"] = []
        other["players"] = []
        _, kept = self.request("/api/event", "PUT", {"baseRev": 0, "event": other}, key="test-shop-key")
        self.assertEqual(kept["event"]["eventId"], "ev-stale")
        self.assertEqual(kept["rev"], saved["rev"])
        _, replaced = self.request("/api/event", "PUT", {"baseRev": kept["rev"], "event": other}, key="test-shop-key")
        self.assertEqual(replaced["event"]["eventId"], "ev-stale-new")

    def player_call(self, path, method="GET", body=None, token=""):
        headers = {"Authorization": f"Player {token}"} if token else None
        return self.request(path, method, body, headers=headers)

    def seated_event(self):
        def person(pid, book_id, name):
            return {
                "id": pid, "bookId": book_id, "name": name,
                "wins": 0, "losses": 0, "draws": 0, "points": 0, "byes": 0,
                "omw": 0, "opponents": [], "dropped": False,
            }
        return {
            "eventId": "ev-players",
            "eventName": "Grand Line Cup",
            "phase": "swiss",
            "players": [
                person("p1", "b1", "Ace"),
                person("p2", "b2", "Zoro"),
                person("p3", "b3", "Sanji"),
                person("p4", "b4", "Robin"),
            ],
            "rounds": [{
                "id": "r1",
                "kind": "swiss",
                "number": 1,
                "name": "Swiss Round 1",
                "pairings": [
                    {"id": "m1", "table": 1, "a": "p1", "b": "p2", "result": None, "bye": False, "resultAt": 0},
                    {"id": "m2", "table": 2, "a": "p3", "b": "p4", "result": None, "bye": False, "resultAt": 0},
                ],
            }],
            "swissRounds": 3,
            "championId": None,
            "startedAt": 1,
            "prizes": {"places": [], "perWinCents": 0},
            "payout": None,
            "updatedAt": 1,
        }

    def test_players_mark_their_own_table(self):
        clipboard.TRIES.clear()
        try:
            self.request("/api/code", "POST", {"code": "ship"}, key="test-shop-key")
            status, first = self.request("/api/signup", "POST", {"name": "Marco", "code": "ship"})
            self.assertEqual(status, 200)
            self.assertFalse(first["already"])
            self.assertTrue(first.get("token"))
            status, dup = self.request("/api/signup", "POST", {"name": "marco", "code": "ship"})
            self.assertEqual(status, 200)
            self.assertTrue(dup["already"])
            self.assertNotIn("token", dup)

            status, ace = self.request("/api/player", "POST", {"name": "Ace", "code": "ship"})
            self.assertEqual(status, 200)
            self.assertEqual(ace["status"], "waiting")
            ace_token = ace["token"]
            status, taken = self.request("/api/player", "POST", {"name": "ace", "code": "ship"})
            self.assertEqual(status, 409)
            self.assertIn("phone", taken["error"].lower())

            status, _ = self.replace_event(self.seated_event())
            self.assertEqual(status, 200)
            status, zoro = self.request("/api/player", "POST", {"name": "Zoro", "code": "ship"})
            self.assertEqual(status, 200)
            self.assertEqual(zoro["status"], "roster")
            zoro_token = zoro["token"]

            status, table = self.player_call("/api/table", token=ace_token)
            self.assertEqual(status, 200)
            self.assertEqual(table["opponent"], "Zoro")
            self.assertEqual(table["table"], 1)
            raw_table = json.dumps(table)
            self.assertNotIn("Sanji", raw_table)
            self.assertNotIn("Robin", raw_table)
            self.assertNotIn("cents", raw_table)
            self.assertNotIn(ace_token, raw_table)
            status, _ = self.player_call("/api/table")
            self.assertEqual(status, 401)
            status, _ = self.player_call("/api/report", "POST", {"action": "win"})
            self.assertEqual(status, 401)
            status, blocked = self.request(
                "/api/event", "PUT",
                {"baseRev": 0, "event": self.sample_event(event_id="ev-nope")},
                headers={"Authorization": f"Player {ace_token}"},
            )
            self.assertEqual(status, 401)

            clipboard.TRIES.clear()
            status, pending = self.player_call("/api/report", "POST", {"action": "win"}, ace_token)
            self.assertEqual(status, 200)
            self.assertIsNone(pending["official"])
            self.assertEqual(pending["yourClaim"], "win")
            _, got = self.request("/api/event", key="test-shop-key")
            match = got["event"]["rounds"][0]["pairings"][0]
            self.assertIsNone(match["result"])
            self.assertNotIn(ace_token, json.dumps(got))

            status, agreed = self.player_call("/api/report", "POST", {"action": "accept"}, zoro_token)
            self.assertEqual(status, 200)
            self.assertEqual(agreed["official"], "loss")
            self.assertTrue(agreed["locked"])
            _, got = self.request("/api/event", key="test-shop-key")
            match = got["event"]["rounds"][0]["pairings"][0]
            self.assertEqual(match["result"], "a")
            self.assertEqual(match["resultBy"], "players")
            self.assertFalse(match["dispute"])
            agreed_at = match["resultAt"]

            stale = self.seated_event()
            stale["rounds"][0]["pairings"][0]["result"] = None
            stale["rounds"][0]["pairings"][0]["resultAt"] = 1
            status, kept = self.request("/api/event", "PUT", {"baseRev": 0, "event": stale}, key="test-shop-key")
            self.assertEqual(status, 200)
            kept_match = kept["event"]["rounds"][0]["pairings"][0]
            self.assertEqual(kept_match["result"], "a")
            self.assertEqual(kept_match["claims"]["a"]["result"], "a")
            self.assertEqual(kept_match["claims"]["b"]["result"], "a")

            status, late = self.player_call("/api/report", "POST", {"action": "win"}, ace_token)
            self.assertEqual(status, 409)

            _, got = self.request("/api/event", key="test-shop-key")
            event = got["event"]
            seat = event["rounds"][0]["pairings"][0]
            seat["result"] = "b"
            seat["resultAt"] = agreed_at
            seat["resultBy"] = "desk"
            seat["claims"] = {"a": None, "b": None}
            status, saved = self.request("/api/event", "PUT", {"baseRev": got["rev"], "event": event}, key="test-shop-key")
            self.assertEqual(status, 200)
            self.assertEqual(saved["event"]["rounds"][0]["pairings"][0]["result"], "b")
            self.assertEqual(saved["event"]["rounds"][0]["pairings"][0]["resultBy"], "desk")
            clipboard.TRIES.clear()
            status, denied = self.player_call("/api/report", "POST", {"action": "win"}, ace_token)
            self.assertEqual(status, 409)
            self.assertIn("counter", denied["error"].lower())
            _, got = self.request("/api/event", key="test-shop-key")
            self.assertEqual(got["event"]["rounds"][0]["pairings"][0]["result"], "b")

            event = got["event"]
            seat = event["rounds"][0]["pairings"][0]
            seat["result"] = None
            seat["resultAt"] = agreed_at + 1
            seat["resultBy"] = None
            seat["claims"] = {"a": None, "b": None}
            seat["dispute"] = False
            status, cleared = self.request("/api/event", "PUT", {"baseRev": got["rev"], "event": event}, key="test-shop-key")
            self.assertEqual(status, 200)
            self.assertIsNone(cleared["event"]["rounds"][0]["pairings"][0]["result"])
            time.sleep(0.02)
            clipboard.TRIES.clear()
            status, again = self.player_call("/api/report", "POST", {"action": "win"}, ace_token)
            self.assertEqual(status, 200)
            self.assertIsNone(again["official"])
            status, fight = self.player_call("/api/report", "POST", {"action": "wrong"}, zoro_token)
            self.assertEqual(status, 200)
            self.assertTrue(fight["dispute"])
            self.assertIsNone(fight["official"])
            _, got = self.request("/api/event", key="test-shop-key")
            fight_match = got["event"]["rounds"][0]["pairings"][0]
            self.assertIsNone(fight_match["result"])
            self.assertTrue(fight_match["dispute"])
            status, stuck = self.player_call("/api/report", "POST", {"action": "win"}, ace_token)
            self.assertEqual(status, 409)

            status, _ = self.request("/api/phone/reset", "POST", {"name": "Ace"}, key="test-shop-key")
            self.assertEqual(status, 200)
            status, _ = self.player_call("/api/table", token=ace_token)
            self.assertEqual(status, 401)
            clipboard.TRIES.clear()
            status, fresh = self.request("/api/player", "POST", {"name": "Ace", "code": "ship"})
            self.assertEqual(status, 200)
            self.assertNotEqual(fresh["token"], ace_token)
            status, _ = self.request("/api/phone/reset", "POST", {"name": "Ace"})
            self.assertEqual(status, 401)
        finally:
            clipboard.TRIES.clear()
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk.get("waiting") or []:
                if row["name"] in {"Marco", "Ace", "Zoro"}:
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")

    def test_same_phone_rejoins_after_a_reset(self):
        clipboard.TRIES.clear()
        try:
            self.request("/api/code", "POST", {"code": "ship"}, key="test-shop-key")
            status, joined = self.request("/api/player", "POST", {"name": "Koala", "code": "ship"})
            self.assertEqual(status, 200)
            token = joined["token"]
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk["waiting"]:
                if row["name"] == "Koala":
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")
            fresh = self.seated_event()
            fresh["eventId"] = "ev-next"
            fresh["phase"] = "setup"
            fresh["players"] = []
            fresh["rounds"] = []
            status, _ = self.replace_event(fresh)
            self.assertEqual(status, 200)
            status, table = self.player_call("/api/table", token=token)
            self.assertEqual(status, 200)
            self.assertEqual(table["status"], "idle")
            status, blocked = self.request("/api/player", "POST", {"name": "Koala", "code": "ship"})
            self.assertEqual(status, 409)
            status, again = self.player_call("/api/player", "POST", {"name": "Koala", "code": "ship"}, token=token)
            self.assertEqual(status, 200)
            self.assertEqual(again["token"], token)
            self.assertEqual(again["status"], "waiting")
            _, desk = self.request("/api/desk", key="test-shop-key")
            self.assertIn("Koala", [row["name"] for row in desk["waiting"]])
            status, table = self.player_call("/api/table", token=token)
            self.assertEqual(table["status"], "waiting")
        finally:
            clipboard.TRIES.clear()
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk.get("waiting") or []:
                if row["name"] == "Koala":
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")

    def test_signup_saves_phone_and_email(self):
        clipboard.TRIES.clear()
        name = "Promo Fan"
        try:
            self.request("/api/code", "POST", {"code": "ship"}, key="test-shop-key")
            _, book_before = self.request("/api/book", key="test-shop-key")
            status, missing = self.request("/api/player", "POST", {
                "name": name, "code": "ship", "phone": "", "email": "fan@example.com",
            })
            self.assertEqual(status, 400)
            self.assertIn("10 digits", missing["error"])
            status, bad_mail = self.request("/api/signup", "POST", {
                "name": name, "code": "ship", "phone": "9545551212", "email": "not-an-email",
            })
            self.assertEqual(status, 400)
            self.assertIn("email", bad_mail["error"].lower())
            _, desk = self.request("/api/desk", key="test-shop-key")
            self.assertNotIn(name, [row["name"] for row in desk.get("waiting") or []])
            self.assertNotIn(name, [row["name"] for row in desk.get("contacts") or []])

            status, joined = self.request("/api/player", "POST", {
                "name": name,
                "code": "ship",
                "phone": "(954) 555-1212",
                "email": "Fan@Example.com",
            })
            self.assertEqual(status, 200)
            token = joined["token"]
            _, desk = self.request("/api/desk", key="test-shop-key")
            row = next(item for item in desk["waiting"] if item["name"] == name)
            self.assertEqual(row["phone"], "9545551212")
            self.assertEqual(row["email"], "fan@example.com")
            saved = next(item for item in desk["contacts"] if item["name"] == name)
            self.assertEqual(saved["phone"], "9545551212")
            self.assertEqual(saved["email"], "fan@example.com")

            status, again = self.player_call("/api/player", "POST", {
                "name": name,
                "code": "ship",
                "phone": "1-954-555-1212",
                "email": "FAN@example.com",
            }, token)
            self.assertEqual(status, 200)
            self.assertEqual(again["token"], token)
            _, desk = self.request("/api/desk", key="test-shop-key")
            saved = next(item for item in desk["contacts"] if item["name"] == name)
            self.assertEqual(saved["phone"], "9545551212")
            self.assertEqual(saved["email"], "fan@example.com")

            status, table = self.player_call("/api/table", token=token)
            self.assertEqual(status, 200)
            self.assertNotIn("phone", table)
            self.assertNotIn("email", table)
            self.assertNotIn("fan@example.com", json.dumps(table))
            _, book_after = self.request("/api/book", key="test-shop-key")
            self.assertEqual(book_after, book_before)
            _, event = self.request("/api/event", key="test-shop-key")
            self.assertNotIn("fan@example.com", json.dumps(event).lower())

            row = next(item for item in desk["waiting"] if item["name"] == name)
            status, taken = self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")
            self.assertEqual(status, 200)
            self.assertEqual(taken["name"], name)
            _, desk = self.request("/api/desk", key="test-shop-key")
            self.assertNotIn(name, [item["name"] for item in desk["waiting"]])
            saved = next(item for item in desk["contacts"] if item["name"] == name)
            self.assertEqual(saved["email"], "fan@example.com")
            self.assertEqual(saved["phone"], "9545551212")

            status, _ = self.request("/api/phone/reset", "POST", {"name": name}, key="test-shop-key")
            self.assertEqual(status, 200)
            _, desk = self.request("/api/desk", key="test-shop-key")
            saved = next(item for item in desk["contacts"] if item["name"] == name)
            self.assertEqual(saved["phone"], "9545551212")
        finally:
            clipboard.TRIES.clear()
            clipboard.STATE.get("contacts", {}).pop(name.lower(), None)
            clipboard.STATE.get("phones", {}).pop(name.lower(), None)
            _, desk = self.request("/api/desk", key="test-shop-key")
            for row in desk.get("waiting") or []:
                if row["name"] == name:
                    self.request(f"/api/waiting/{row['id']}/take", "POST", key="test-shop-key")

    def test_public_link_uses_the_live_domain(self):
        previous = os.environ.get("RAILWAY_PUBLIC_DOMAIN")
        os.environ["RAILWAY_PUBLIC_DOMAIN"] = "https://grand-line.up.railway.app/"
        try:
            _, desk = self.request("/api/desk", key="test-shop-key")
            self.assertEqual(desk["link"], "https://grand-line.up.railway.app/signup.html")
        finally:
            if previous is None:
                os.environ.pop("RAILWAY_PUBLIC_DOMAIN", None)
            else:
                os.environ["RAILWAY_PUBLIC_DOMAIN"] = previous

    def test_public_link_uses_the_request_host(self):
        previous = os.environ.pop("RAILWAY_PUBLIC_DOMAIN", None)
        try:
            _, desk = self.request(
                "/api/desk",
                key="test-shop-key",
                headers={"X-Forwarded-Host": "cup.example.com", "X-Forwarded-Proto": "https"},
            )
            self.assertEqual(desk["link"], "https://cup.example.com/signup.html")
        finally:
            if previous is not None:
                os.environ["RAILWAY_PUBLIC_DOMAIN"] = previous

    def test_data_dir_prefers_an_explicit_folder(self):
        previous_data = os.environ.get("GRAND_LINE_DATA")
        previous_volume = os.environ.get("RAILWAY_VOLUME_MOUNT_PATH")
        os.environ["GRAND_LINE_DATA"] = "/tmp/glc-book"
        os.environ["RAILWAY_VOLUME_MOUNT_PATH"] = "/data"
        try:
            self.assertEqual(clipboard.data_dir_from_env(), "/tmp/glc-book")
            os.environ.pop("GRAND_LINE_DATA")
            self.assertEqual(clipboard.data_dir_from_env(), "/data")
        finally:
            if previous_data is None:
                os.environ.pop("GRAND_LINE_DATA", None)
            else:
                os.environ["GRAND_LINE_DATA"] = previous_data
            if previous_volume is None:
                os.environ.pop("RAILWAY_VOLUME_MOUNT_PATH", None)
            else:
                os.environ["RAILWAY_VOLUME_MOUNT_PATH"] = previous_volume


if __name__ == "__main__":
    unittest.main()
