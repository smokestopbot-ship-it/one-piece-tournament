#!/usr/bin/env python3
"""Shared clipboard for the Toxic Gauntlet desk.

Players add a name, phone, and email. The desk reads that list
and keeps the store-credit log here. The specials list is only
the people who ticked the box.
"""

import hmac
import json
import os
import re
import secrets
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "server" / "data"
LOCK = threading.Lock()
STATE = {"code": "", "waiting": [], "book": None, "event": None, "eventRev": 0, "phones": {}, "contacts": {}}
SHOP_KEY = ""
TRIES = {}

KINDS = {"prize", "award", "spend"}
STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml",
}


def empty_book():
    return {"players": [], "entries": [], "events": [], "updatedAt": 0}


def lock_down(path):
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def data_dir_from_env():
    for key in ("GRAND_LINE_DATA", "RAILWAY_VOLUME_MOUNT_PATH"):
        value = os.environ.get(key, "").strip()
        if value:
            return value
    return None


def configure(data_dir=None, shop_key=None):
    global DATA_DIR, SHOP_KEY, STATE
    if data_dir:
        DATA_DIR = Path(data_dir)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    key_path = DATA_DIR / "shop-key"
    if shop_key:
        SHOP_KEY = shop_key.strip()
    elif os.environ.get("SHOP_KEY", "").strip():
        SHOP_KEY = os.environ["SHOP_KEY"].strip()
    elif key_path.exists():
        SHOP_KEY = key_path.read_text().strip()
    else:
        SHOP_KEY = secrets.token_urlsafe(24)
    key_path.write_text(SHOP_KEY)
    lock_down(key_path)
    store_path = DATA_DIR / "store.json"
    if store_path.exists():
        loaded = json.loads(store_path.read_text())
        event = loaded.get("event")
        STATE = {
            "code": loaded.get("code") or "",
            "waiting": loaded.get("waiting") or [],
            "book": loaded.get("book") or empty_book(),
            "event": event if isinstance(event, dict) else None,
            "eventRev": as_int(loaded.get("eventRev")) or 0,
            "phones": clean_phones(loaded.get("phones")),
            "contacts": clean_contacts(loaded.get("contacts")),
        }
    else:
        STATE = {
            "code": "",
            "waiting": [],
            "book": empty_book(),
            "event": None,
            "eventRev": 0,
            "phones": {},
            "contacts": {},
        }
    if not isinstance(STATE["book"], dict):
        STATE["book"] = empty_book()


def flush():
    path = DATA_DIR / "store.json"
    tmp = DATA_DIR / "store.tmp"
    tmp.write_text(json.dumps(STATE))
    lock_down(tmp)
    tmp.replace(path)


def lan_ip():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def share_host():
    """A named address. Message apps turn name.local into a tap. A raw IP stays plain text."""
    raw = socket.gethostname().strip().rstrip(".")
    if raw.endswith(".local"):
        host = raw
    elif raw and "." not in raw and raw.lower() != "localhost":
        host = raw + ".local"
    else:
        host = ""
    if host and re.fullmatch(r"[A-Za-z0-9.-]+", host):
        return host
    try:
        local = subprocess.check_output(["scutil", "--get", "LocalHostName"], text=True, timeout=2).strip()
    except (OSError, subprocess.SubprocessError):
        local = ""
    if local and re.fullmatch(r"[A-Za-z0-9-]+", local):
        return local + ".local"
    return lan_ip()


def host_is_public(host):
    name = (host or "").strip().lower().rstrip(".")
    if not name or name in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}:
        return False
    if name.endswith(".local") or ":" in name:
        return False
    if re.fullmatch(r"\d{1,3}(?:\.\d{1,3}){3}", name):
        return False
    return bool(re.fullmatch(r"[a-z0-9.-]+", name)) and "." in name and not name.startswith(".")


def public_base():
    raw = os.environ.get("RAILWAY_PUBLIC_DOMAIN", "").strip()
    raw = re.sub(r"^https?://", "", raw, flags=re.IGNORECASE).strip().strip("/")
    host = raw.split("/")[0].split(":")[0]
    if host_is_public(host):
        return "https://" + host
    return ""


def signup_url(port, request_host="", request_proto=""):
    """Players get a normal https link when the desk is on the internet.
    On the shop laptop, the link stays the wifi name."""
    base = public_base()
    if base:
        return base + "/signup.html"
    raw_host = (request_host or "").split(",")[0].strip()
    name = raw_host[1:].split("]")[0] if raw_host.startswith("[") else raw_host.split(":")[0]
    if host_is_public(name):
        proto = (request_proto or "https").split(",")[0].strip().lower()
        if proto not in ("http", "https"):
            proto = "https"
        shown = name
        if ":" in raw_host and not raw_host.startswith("[") and not raw_host.endswith((":80", ":443")):
            shown = raw_host
        return f"{proto}://{shown}/signup.html"
    return f"http://{share_host()}:{port}/signup.html"


def clean_name(value):
    if not isinstance(value, str):
        return ""
    text = "".join(ch for ch in value if ch >= " " and ch != "\x7f")
    text = " ".join(text.split())
    if not text or len(text) > 40:
        return ""
    if not any(ch.isalnum() for ch in text):
        return ""
    return text


def same_secret(left, right):
    if not isinstance(left, str) or not isinstance(right, str):
        return False
    left_b = left.encode()
    right_b = right.encode()
    if len(left_b) != len(right_b):
        return False
    return hmac.compare_digest(left_b, right_b)


def clean_code(value):
    if not isinstance(value, str):
        return None
    code = "".join(ch for ch in value.upper() if ch.isalnum())
    if code and not 3 <= len(code) <= 12:
        return None
    return code


def as_int(value):
    if type(value) is bool:
        return None
    if type(value) is int:
        return value
    if type(value) is float and value.is_integer():
        return int(value)
    return None


def clean_text(value, limit):
    if value is None:
        return ""
    if not isinstance(value, str):
        return None
    if len(value) > limit:
        return None
    return value


def clean_player(raw):
    if not isinstance(raw, dict):
        return None
    pid = raw.get("id")
    if not isinstance(pid, str) or not pid or len(pid) > 40:
        return None
    name = clean_name(raw.get("name"))
    if not name:
        return None
    created = as_int(raw.get("createdAt"))
    if created is None:
        created = 0
    player = {"id": pid, "name": name, "createdAt": created}
    if raw.get("demo") is True:
        player["demo"] = True
    return player


def clean_entry(raw):
    if not isinstance(raw, dict):
        return None
    eid = raw.get("id")
    player_id = raw.get("playerId")
    if not isinstance(eid, str) or not eid or len(eid) > 40:
        return None
    if not isinstance(player_id, str) or not player_id or len(player_id) > 40:
        return None
    cents = as_int(raw.get("cents"))
    if cents is None or not -10_000_000 <= cents <= 10_000_000:
        return None
    kind = raw.get("kind")
    if kind not in KINDS:
        return None
    note = clean_text(raw.get("note") or "", 200)
    event_name = clean_text(raw.get("eventName") or "", 80)
    event_id = clean_text(raw.get("eventId") or "", 40)
    if note is None or event_name is None or event_id is None:
        return None
    at = as_int(raw.get("at")) or 0
    entry = {
        "id": eid,
        "playerId": player_id,
        "cents": cents,
        "kind": kind,
        "note": note,
        "eventName": event_name,
        "eventId": event_id,
        "at": at,
    }
    if raw.get("voided") is True:
        entry["voided"] = True
    return entry


def clean_event(raw):
    if not isinstance(raw, dict):
        return None
    if not isinstance(raw.get("id"), str) or not raw["id"] or len(raw["id"]) > 40:
        return None
    try:
        encoded = json.dumps(raw)
    except (TypeError, ValueError):
        return None
    if len(encoded) > 20000:
        return None
    return json.loads(encoded)


def clean_book(raw):
    if not isinstance(raw, dict):
        return None
    players_in = raw.get("players")
    entries_in = raw.get("entries")
    events_in = raw.get("events") or []
    if not isinstance(players_in, list) or not isinstance(entries_in, list) or not isinstance(events_in, list):
        return None
    if len(players_in) > 500 or len(entries_in) > 2000 or len(events_in) > 40:
        return None
    players = []
    for item in players_in:
        player = clean_player(item)
        if not player:
            return None
        players.append(player)
    entries = []
    for item in entries_in:
        entry = clean_entry(item)
        if not entry:
            return None
        entries.append(entry)
    events = []
    for item in events_in:
        event = clean_event(item)
        if not event:
            return None
        events.append(event)
    return {"players": players, "entries": entries, "events": events}


def merge_book(stored, incoming):
    players = {p["id"]: p for p in stored.get("players") or []}
    for player in incoming["players"]:
        players[player["id"]] = player
    entries = {e["id"]: e for e in stored.get("entries") or []}
    for entry in incoming["entries"]:
        old = entries.get(entry["id"])
        if old and old.get("voided"):
            entry["voided"] = True
        entries[entry["id"]] = entry
    events = {}
    for event in list(stored.get("events") or []) + incoming["events"]:
        if isinstance(event, dict) and event.get("id"):
            events[event["id"]] = event
    event_list = sorted(events.values(), key=lambda item: item.get("endedAt") or 0, reverse=True)[:40]
    return {
        "players": list(players.values()),
        "entries": list(entries.values()),
        "events": event_list,
        "updatedAt": int(time.time() * 1000),
    }


PHASES = {"setup", "swiss", "complete"}
RESULTS = {"a", "b", "draw"}


def clean_id(value):
    if not isinstance(value, str) or not value or len(value) > 40:
        return None
    return value


def clean_count(raw, key):
    if raw.get(key) is None:
        return 0
    value = as_int(raw.get(key))
    if value is None or not 0 <= value <= 100000:
        return None
    return value


def clean_roster_player(raw):
    if not isinstance(raw, dict):
        return None
    pid = clean_id(raw.get("id"))
    name = clean_name(raw.get("name"))
    if not pid or not name:
        return None
    book_id = raw.get("bookId") or ""
    if book_id and clean_id(book_id) is None:
        return None
    numbers = [clean_count(raw, key) for key in ("wins", "losses", "draws", "points", "byes")]
    if any(value is None for value in numbers):
        return None
    wins, losses, draws, points, byes = numbers
    omw = raw.get("omw")
    if type(omw) is bool or not isinstance(omw, (int, float)) or not 0 <= float(omw) <= 1:
        omw = 0
    opponents = raw.get("opponents") or []
    if not isinstance(opponents, list) or len(opponents) > 64:
        return None
    cleaned_opponents = []
    for item in opponents:
        opp = clean_id(item)
        if not opp:
            return None
        cleaned_opponents.append(opp)
    return {
        "id": pid,
        "bookId": book_id,
        "name": name,
        "wins": wins,
        "losses": losses,
        "draws": draws,
        "points": points,
        "byes": byes,
        "omw": float(omw),
        "opponents": cleaned_opponents,
        "dropped": raw.get("dropped") is True,
        "droppedAt": as_int(raw.get("droppedAt")) or 0,
    }


def clean_phone(raw):
    if not isinstance(raw, str):
        return None
    digits = re.sub(r"\D", "", raw)
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    if len(digits) != 10:
        return None
    return digits


def clean_email(raw):
    if not isinstance(raw, str):
        return None
    email = raw.strip().lower()
    if not 6 <= len(email) <= 80 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return None
    return email


def clean_contacts(raw):
    """Signup contacts stay out of the credit book and out of the event."""
    if not isinstance(raw, dict):
        return {}
    cleaned = {}
    for key, row in list(raw.items())[:500]:
        if not isinstance(row, dict):
            continue
        name = clean_name(row.get("name") if isinstance(row.get("name"), str) else str(key))
        phone = clean_phone(row.get("phone") if isinstance(row.get("phone"), str) else "")
        email = clean_email(row.get("email") if isinstance(row.get("email"), str) else "")
        if not name or not phone or not email:
            continue
        opted_in = row.get("marketing_opt_in") is True
        cleaned[name.lower()] = {
            "name": name,
            "phone": phone,
            "email": email,
            "marketing_opt_in": opted_in,
            "marketing_opt_in_at": as_int(row.get("marketing_opt_in_at")) if opted_in or row.get("marketing_opt_in") is False else None,
            "at": as_int(row.get("at")) or 0,
        }
    return cleaned


def remember_contact(name, phone, email, opt_in=False):
    STATE.setdefault("contacts", {})
    now = int(time.time() * 1000)
    opted_in = opt_in is True
    STATE["contacts"][name.lower()] = {
        "name": name,
        "phone": phone,
        "email": email,
        "marketing_opt_in": opted_in,
        "marketing_opt_in_at": now,
        "at": now,
    }
    if len(STATE["contacts"]) > 500:
        oldest = sorted(STATE["contacts"].items(), key=lambda item: item[1].get("at") or 0)
        for drop_key, _row in oldest[: len(STATE["contacts"]) - 500]:
            STATE["contacts"].pop(drop_key, None)


def clean_phones(raw):
    """Player phones stay out of the event. A desk save cannot wipe them."""
    if not isinstance(raw, dict):
        return {}
    cleaned = {}
    for key, row in list(raw.items())[:500]:
        if not isinstance(row, dict):
            continue
        token = row.get("token")
        if not isinstance(token, str) or not 20 <= len(token) <= 200:
            continue
        name = clean_name(row.get("name") if isinstance(row.get("name"), str) else str(key))
        if not name:
            continue
        cleaned[name.lower()] = {"token": token, "name": name}
    return cleaned


def clean_claim(raw):
    if not isinstance(raw, dict):
        return None
    result = raw.get("result")
    if result not in RESULTS:
        return None
    at = as_int(raw.get("at"))
    if at is None or at < 0:
        return None
    return {"result": result, "at": at}


def clean_pairing(raw):
    if not isinstance(raw, dict):
        return None
    match_id = clean_id(raw.get("id"))
    side_a = clean_id(raw.get("a"))
    if not match_id or not side_a:
        return None
    side_b = raw.get("b")
    if side_b is not None and clean_id(side_b) is None:
        return None
    result = raw.get("result")
    if result is not None and result not in RESULTS:
        return None
    table = raw.get("table")
    if table == "BYE":
        shown = "BYE"
    else:
        shown = as_int(table)
        if shown is None or not 0 <= shown <= 500:
            return None
    result_by = raw.get("resultBy")
    if result_by not in ("desk", "players"):
        result_by = None
    claims_in = raw.get("claims") if isinstance(raw.get("claims"), dict) else {}
    pairing = {
        "id": match_id,
        "table": shown,
        "a": side_a,
        "b": side_b if side_b is None else clean_id(side_b),
        "result": result,
        "bye": raw.get("bye") is True,
        "resultAt": as_int(raw.get("resultAt")) or 0,
        "resultBy": result_by,
        "claims": {
            "a": clean_claim(claims_in.get("a")),
            "b": clean_claim(claims_in.get("b")),
        },
        "dispute": False,
    }
    resolve_match(pairing)
    return pairing


def clean_round(raw):
    if not isinstance(raw, dict):
        return None
    round_id = clean_id(raw.get("id"))
    name = clean_text(raw.get("name") or "", 80)
    number = as_int(raw.get("number"))
    if not round_id or name is None or number is None or not 1 <= number <= 20:
        return None
    if raw.get("kind") != "swiss":
        return None
    pairings_in = raw.get("pairings")
    if not isinstance(pairings_in, list) or len(pairings_in) > 128:
        return None
    pairings = []
    for item in pairings_in:
        pairing = clean_pairing(item)
        if not pairing:
            return None
        pairings.append(pairing)
    return {"id": round_id, "kind": "swiss", "number": number, "name": name, "pairings": pairings}


def clean_prizes(raw):
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        return None
    places_in = raw.get("places") or []
    if not isinstance(places_in, list) or len(places_in) > 32:
        return None
    places = []
    for item in places_in:
        cents = as_int(item)
        if cents is None or not 0 <= cents <= 10_000_000:
            return None
        places.append(cents)
    per_win = as_int(raw.get("perWinCents"))
    if raw.get("perWinCents") is None:
        per_win = 0
    if per_win is None or not 0 <= per_win <= 10_000_000:
        return None
    return {"places": places, "perWinCents": per_win}


def clean_payout(raw):
    if raw is None:
        return None
    if not isinstance(raw, dict):
        return False
    posted = as_int(raw.get("postedAt"))
    ids = raw.get("entryIds")
    if posted is None or not isinstance(ids, list) or len(ids) > 256:
        return False
    cleaned = []
    for item in ids:
        if not clean_id(item):
            return False
        cleaned.append(item)
    return {"postedAt": posted, "entryIds": cleaned}


def clean_open_event(raw):
    if not isinstance(raw, dict):
        return None
    try:
        encoded = json.dumps(raw)
    except (TypeError, ValueError):
        return None
    if len(encoded) > 500_000:
        return None
    event_id = clean_id(raw.get("eventId"))
    name = clean_text(raw.get("eventName") or "", 80)
    if not event_id or name is None or raw.get("phase") not in PHASES:
        return None
    players_in = raw.get("players")
    rounds_in = raw.get("rounds")
    if not isinstance(players_in, list) or not isinstance(rounds_in, list):
        return None
    if len(players_in) > 256 or len(rounds_in) > 16:
        return None
    players = []
    for item in players_in:
        player = clean_roster_player(item)
        if not player:
            return None
        players.append(player)
    rounds = []
    for item in rounds_in:
        pairing_round = clean_round(item)
        if not pairing_round:
            return None
        rounds.append(pairing_round)
    prizes = clean_prizes(raw.get("prizes"))
    payout = clean_payout(raw.get("payout"))
    if prizes is None or payout is False:
        return None
    champion = raw.get("championId")
    if champion is not None and not clean_id(champion):
        return None
    started = raw.get("startedAt")
    if started is not None and as_int(started) is None:
        return None
    swiss = as_int(raw.get("swissRounds"))
    if raw.get("swissRounds") is None:
        swiss = 0
    if swiss is None or not 0 <= swiss <= 20:
        return None
    return {
        "eventId": event_id,
        "eventName": name or "Locals",
        "phase": raw["phase"],
        "players": players,
        "rounds": rounds,
        "swissRounds": swiss,
        "championId": clean_id(champion) if champion else None,
        "startedAt": as_int(started) if started is not None else None,
        "prizes": prizes,
        "payout": payout,
        "updatedAt": as_int(raw.get("updatedAt")) or 0,
    }


def resolve_match(match):
    """The score counts when both players say the same thing, or when the desk sets it."""
    if not isinstance(match, dict):
        return match
    claims_in = match.get("claims") if isinstance(match.get("claims"), dict) else {}
    claims = {"a": claims_in.get("a"), "b": claims_in.get("b")}
    match["claims"] = claims
    if match.get("bye"):
        match["dispute"] = False
        return match
    result = match.get("result") if match.get("result") in RESULTS else None
    match["result"] = result
    result_by = match.get("resultBy")
    if result_by not in ("desk", "players"):
        result_by = None
    match["resultBy"] = result_by
    if result and result_by != "players":
        lock_at = match.get("resultAt") or 0
        for side in ("a", "b"):
            claim = claims.get(side)
            if isinstance(claim, dict) and (claim.get("at") or 0) <= lock_at:
                claims[side] = None
        match["dispute"] = False
        return match
    if result is None and result_by != "players":
        lock_at = match.get("resultAt") or 0
        if lock_at:
            for side in ("a", "b"):
                claim = claims.get(side)
                if isinstance(claim, dict) and (claim.get("at") or 0) <= lock_at:
                    claims[side] = None
    side_a = claims.get("a") if isinstance(claims.get("a"), dict) else None
    side_b = claims.get("b") if isinstance(claims.get("b"), dict) else None
    claims["a"] = side_a
    claims["b"] = side_b
    if side_a and side_b and side_a.get("result") == side_b.get("result") and side_a.get("result") in RESULTS:
        match["result"] = side_a["result"]
        match["resultAt"] = max(side_a.get("at") or 0, side_b.get("at") or 0)
        match["resultBy"] = "players"
        match["dispute"] = False
    elif side_a and side_b:
        match["dispute"] = True
        match["result"] = None
        match["resultBy"] = None
    else:
        match["dispute"] = False
        if result_by == "players" and result:
            match["result"] = result
            match["resultBy"] = "players"
            return match
        if side_a or side_b:
            match["result"] = None
            match["resultBy"] = None
    return match


def later_claim(left, right):
    if not isinstance(right, dict):
        return left if isinstance(left, dict) else None
    if not isinstance(left, dict):
        return {"result": right["result"], "at": right.get("at") or 0}
    if (right.get("at") or 0) >= (left.get("at") or 0):
        return {"result": right["result"], "at": right.get("at") or 0}
    return {"result": left["result"], "at": left.get("at") or 0}


def merge_match(base, other):
    """Union each side's latest claim, then keep the newer official result."""
    if not other:
        resolve_match(base)
        return base
    base_claims = base.get("claims") or {}
    other_claims = other.get("claims") or {}
    base["claims"] = {
        "a": later_claim(base_claims.get("a"), other_claims.get("a")),
        "b": later_claim(base_claims.get("b"), other_claims.get("b")),
    }
    base_at = base.get("resultAt") or 0
    other_at = other.get("resultAt") or 0
    take_other = other_at > base_at or (other_at == base_at and other.get("result") and not base.get("result"))
    if take_other:
        base["result"] = other.get("result")
        base["resultAt"] = other_at
        base["resultBy"] = other.get("resultBy")
    resolve_match(base)
    return base


def overlay_results(base_rounds, extra_rounds):
    extra = {}
    for pairing_round in extra_rounds:
        for match in pairing_round["pairings"]:
            extra[match["id"]] = match
    for pairing_round in base_rounds:
        pairing_round["pairings"] = [
            merge_match(dict(match), extra.get(match["id"]))
            for match in pairing_round["pairings"]
        ]
    return base_rounds


def merge_players(base, incoming, setup):
    by_id = {player["id"]: player for player in base}
    for player in incoming:
        old = by_id.get(player["id"])
        if not old:
            if setup:
                by_id[player["id"]] = player
            continue
        if (player.get("droppedAt") or 0) > (old.get("droppedAt") or 0):
            old["dropped"] = player["dropped"]
            old["droppedAt"] = player["droppedAt"]
    return list(by_id.values())


def merge_event(stored, stored_rev, incoming, base_rev):
    now = int(time.time() * 1000)
    if not stored:
        incoming["updatedAt"] = now
        return incoming, max(stored_rev, 0) + 1
    current = base_rev == stored_rev
    if incoming["eventId"] != stored["eventId"]:
        if current:
            incoming["updatedAt"] = now
            return incoming, stored_rev + 1
        return stored, stored_rev
    if current:
        event = incoming
        event["rounds"] = overlay_results(event["rounds"], stored.get("rounds") or [])
        event["updatedAt"] = now
        return event, stored_rev + 1
    event = json.loads(json.dumps(stored))
    event["players"] = merge_players(event["players"], incoming["players"], event["phase"] == "setup")
    event["rounds"] = overlay_results(event["rounds"], incoming["rounds"])
    have = {pairing_round["id"] for pairing_round in event["rounds"]}
    max_number = max([pairing_round["number"] for pairing_round in event["rounds"]] or [0])
    for pairing_round in incoming["rounds"]:
        if pairing_round["id"] not in have and pairing_round["number"] > max_number:
            event["rounds"].append(pairing_round)
            max_number = pairing_round["number"]
    if incoming.get("payout") and not event.get("payout"):
        event["payout"] = incoming["payout"]
    event["updatedAt"] = now
    return event, stored_rev + 1


def remember_phone(name):
    token = secrets.token_urlsafe(24)
    STATE["phones"][name.lower()] = {"token": token, "name": name}
    return token


def phone_name_for_token(token):
    if not isinstance(token, str) or not 20 <= len(token) <= 200:
        return ""
    for key, row in STATE["phones"].items():
        saved = row.get("token") if isinstance(row, dict) else ""
        if isinstance(saved, str) and len(saved) == len(token) and hmac.compare_digest(saved, token):
            return key
    return ""


def player_view_result(code, side):
    if code == "draw":
        return "draw"
    if code == side:
        return "win"
    if code in RESULTS:
        return "loss"
    return None


def blank_table(name, status):
    return {
        "ok": True,
        "name": name,
        "status": status,
        "roundName": None,
        "table": None,
        "you": name,
        "opponent": None,
        "yourClaim": None,
        "theirClaim": None,
        "official": None,
        "dispute": False,
        "locked": False,
    }


def table_for(name_key):
    """One player's own table. No other tables and no store credit."""
    shown = name_key
    row = STATE["phones"].get(name_key) or {}
    if isinstance(row, dict) and row.get("name"):
        shown = row["name"]
    event = STATE["event"]
    player = None
    if isinstance(event, dict):
        for item in event.get("players") or []:
            if item["name"].lower() == name_key:
                player = item
                shown = item["name"]
                break
    # A finished event is not a table anymore. The same phone can join the next one.
    if isinstance(event, dict) and event.get("phase") == "complete":
        for item in STATE["waiting"]:
            if item["name"].lower() == name_key:
                return blank_table(item["name"], "waiting")
        return blank_table(shown, "idle")
    if not player:
        for item in STATE["waiting"]:
            if item["name"].lower() == name_key:
                return blank_table(item["name"], "waiting")
        return blank_table(shown, "idle")
    if event.get("phase") == "setup" or not event.get("rounds"):
        return blank_table(shown, "soon")
    pairing_round = event["rounds"][-1]
    match = None
    side = None
    for item in pairing_round["pairings"]:
        if item["a"] == player["id"]:
            match = item
            side = "a"
            break
        if item.get("b") == player["id"]:
            match = item
            side = "b"
            break
    finished = event.get("phase") == "complete"
    if not match:
        view = blank_table(shown, "done" if finished else "out")
        view["roundName"] = pairing_round.get("name")
        return view
    if match.get("bye"):
        view = blank_table(shown, "done" if finished else "bye")
        view["roundName"] = pairing_round.get("name")
        view["table"] = "BYE"
        view["official"] = "win"
        view["locked"] = True
        return view
    other_side = "b" if side == "a" else "a"
    other_id = match["b"] if side == "a" else match["a"]
    opponent = ""
    for item in event["players"]:
        if item["id"] == other_id:
            opponent = item["name"]
            break
    claims = match.get("claims") or {}
    mine = claims.get(side) if isinstance(claims.get(side), dict) else None
    theirs = claims.get(other_side) if isinstance(claims.get(other_side), dict) else None
    agreed = match.get("resultBy") == "players" and bool(match.get("result"))
    desk_set = bool(match.get("result")) and match.get("resultBy") != "players"
    view = blank_table(shown, "done" if finished else "table")
    view.update({
        "roundName": pairing_round.get("name"),
        "table": match.get("table"),
        "you": shown,
        "opponent": opponent,
        "yourClaim": player_view_result(mine.get("result"), side) if mine else None,
        "theirClaim": player_view_result(theirs.get("result"), other_side) if theirs else None,
        "official": player_view_result(match.get("result"), side) if match.get("result") else None,
        "dispute": match.get("dispute") is True,
        "locked": bool(desk_set or agreed or finished),
    })
    return view


def limited(ip):
    now = time.time()
    recent = [stamp for stamp in TRIES.get(ip, []) if now - stamp < 60]
    if len(recent) >= 8:
        TRIES[ip] = recent
        return True
    recent.append(now)
    TRIES[ip] = recent
    return False


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def client_ip(self):
        return self.client_address[0]

    def loopback(self):
        return self.client_ip() in ("127.0.0.1", "::1")

    def send_json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.cors()
        self.end_headers()
        self.wfile.write(body)

    def cors(self):
        origin = self.headers.get("Origin") or ""
        allowed = origin == "https://smokestopbot-ship-it.github.io" or origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:")
        if allowed:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
            self.send_header("Vary", "Origin")

    def authorized(self):
        header = self.headers.get("Authorization") or ""
        if not header.startswith("Bearer ") or not SHOP_KEY:
            return False
        return hmac.compare_digest(header[7:].strip(), SHOP_KEY)

    def read_json(self, limit):
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            return None
        if length < 0 or length > limit:
            return None
        try:
            return json.loads(self.rfile.read(length).decode() or "null")
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.cors()
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        if path == "/api/local-key":
            if not self.loopback():
                self.send_json(404, {"error": "Not found."})
                return
            self.send_json(200, {"shopKey": SHOP_KEY})
            return
        if path == "/api/book":
            if not self.authorized():
                self.send_json(401, {"error": "This desk key did not work."})
                return
            with LOCK:
                self.send_json(200, STATE["book"])
            return
        if path == "/api/event":
            if not self.authorized():
                self.send_json(401, {"error": "This desk key did not work."})
                return
            with LOCK:
                self.send_json(200, {"rev": STATE["eventRev"], "event": STATE["event"]})
            return
        if path == "/api/table":
            self.get_table()
            return
        if path == "/api/desk":
            if not self.authorized():
                self.send_json(401, {"error": "This desk key did not work."})
                return
            port = self.server.server_address[1]
            with LOCK:
                waiting = []
                for row in STATE["waiting"]:
                    item = {"id": row["id"], "name": row["name"], "at": row["at"]}
                    if row.get("phone"):
                        item["phone"] = row["phone"]
                    if row.get("email"):
                        item["email"] = row["email"]
                    waiting.append(item)
                contacts = sorted(
                    (
                        {
                            "name": row["name"],
                            "phone": row["phone"],
                            "email": row["email"],
                            "marketing_opt_in": row.get("marketing_opt_in") is True,
                            "marketing_opt_in_at": row.get("marketing_opt_in_at"),
                            "at": row.get("at") or 0,
                        }
                        for row in STATE.get("contacts", {}).values()
                        if isinstance(row, dict)
                    ),
                    key=lambda row: row["at"],
                    reverse=True,
                )
            self.send_json(200, {
                "link": signup_url(
                    port,
                    self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "",
                    self.headers.get("X-Forwarded-Proto") or "",
                ),
                "waiting": waiting,
                "contacts": contacts,
            })
            return
        self.serve_file(path)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/signup":
            self.signup()
            return
        if path == "/api/player":
            self.claim_player()
            return
        if path == "/api/report":
            self.report_result()
            return
        if path == "/api/phone/reset":
            self.reset_phone()
            return
        if path == "/api/code":
            self.set_code()
            return
        if path.startswith("/api/waiting/") and path.endswith("/take"):
            waiting_id = unquote(path[len("/api/waiting/"):-len("/take")])
            self.take(waiting_id)
            return
        self.send_json(404, {"error": "Not found."})

    def do_PUT(self):
        path = urlparse(self.path).path
        if path == "/api/book":
            self.put_book()
            return
        if path == "/api/event":
            self.put_event()
            return
        self.send_json(404, {"error": "Not found."})

    def put_book(self):
        if not self.authorized():
            self.send_json(401, {"error": "This desk key did not work."})
            return
        incoming = clean_book(self.read_json(1_000_000))
        if incoming is None:
            self.send_json(400, {"error": "That credit log could not be saved."})
            return
        with LOCK:
            STATE["book"] = merge_book(STATE["book"], incoming)
            flush()
            saved = STATE["book"]
        self.send_json(200, saved)

    def put_event(self):
        if not self.authorized():
            self.send_json(401, {"error": "This desk key did not work."})
            return
        body = self.read_json(500_000)
        if not isinstance(body, dict):
            self.send_json(400, {"error": "That round could not be saved."})
            return
        incoming = clean_open_event(body.get("event"))
        if incoming is None:
            self.send_json(400, {"error": "That round could not be saved."})
            return
        base_rev = as_int(body.get("baseRev")) or 0
        with LOCK:
            event, rev = merge_event(STATE["event"], STATE["eventRev"], incoming, base_rev)
            STATE["event"] = event
            STATE["eventRev"] = rev
            flush()
            saved = {"rev": rev, "event": event}
        self.send_json(200, saved)

    def signup(self):
        if limited(self.client_ip()):
            self.send_json(429, {"error": "Too many tries. Wait a minute and try again."})
            return
        body = self.read_json(2000)
        if not isinstance(body, dict):
            self.send_json(400, {"error": "Type your name."})
            return
        name = clean_name(body.get("name"))
        if not name:
            self.send_json(400, {"error": "Type the name you want on the list."})
            return
        phone = clean_phone(body.get("phone") if isinstance(body.get("phone"), str) else "")
        email = clean_email(body.get("email") if isinstance(body.get("email"), str) else "")
        if not phone:
            self.send_json(400, {"error": "Type a phone number with 10 digits."})
            return
        if not email:
            self.send_json(400, {"error": "Type an email address."})
            return
        opt_in = body.get("marketing_opt_in") is True
        with LOCK:
            key = name.lower()
            if any(row["name"].lower() == key for row in STATE["waiting"]) or key in STATE["phones"]:
                remember_contact(name, phone, email, opt_in)
                for row in STATE["waiting"]:
                    if row["name"].lower() == key:
                        row["phone"] = phone
                        row["email"] = email
                flush()
                self.send_json(200, {"ok": True, "already": True})
                return
            if len(STATE["waiting"]) >= 200:
                self.send_json(429, {"error": "The list is full. Tell the counter."})
                return
            STATE["waiting"].append({
                "id": secrets.token_hex(4),
                "name": name,
                "phone": phone,
                "email": email,
                "at": int(time.time() * 1000),
            })
            remember_contact(name, phone, email, opt_in)
            token = remember_phone(name)
            flush()
        self.send_json(200, {"ok": True, "already": False, "token": token})

    def set_code(self):
        if not self.authorized():
            self.send_json(401, {"error": "This desk key did not work."})
            return
        body = self.read_json(500)
        if not isinstance(body, dict):
            self.send_json(400, {"error": "That did not save."})
            return
        code = clean_code(body.get("code") if isinstance(body.get("code"), str) else "")
        if code is None:
            self.send_json(400, {"error": "Use 3 to 12 letters or numbers, or leave it blank."})
            return
        with LOCK:
            STATE["code"] = code
            flush()
        self.send_json(200, {"code": code})

    def take(self, waiting_id):
        if not self.authorized():
            self.send_json(401, {"error": "This desk key did not work."})
            return
        if not waiting_id or len(waiting_id) > 40:
            self.send_json(404, {"error": "That name is already off the list."})
            return
        with LOCK:
            row = next((item for item in STATE["waiting"] if item["id"] == waiting_id), None)
            if not row:
                self.send_json(404, {"error": "That name is already off the list."})
                return
            STATE["waiting"] = [item for item in STATE["waiting"] if item["id"] != waiting_id]
            flush()
            name = row["name"]
        self.send_json(200, {"ok": True, "name": name})

    def player_token(self):
        header = self.headers.get("Authorization") or ""
        if not header.startswith("Player "):
            return ""
        token = header[7:].strip()
        if not 20 <= len(token) <= 200:
            return ""
        return token

    def get_table(self):
        token = self.player_token()
        if not token:
            if limited(self.client_ip()):
                self.send_json(429, {"error": "Too many tries. Wait a minute and try again."})
                return
            self.send_json(401, {"error": "Open the signup link and enter your name again."})
            return
        with LOCK:
            name_key = phone_name_for_token(token)
            if not name_key:
                missing = True
                view = None
            else:
                missing = False
                view = table_for(name_key)
        if missing:
            if limited(self.client_ip()):
                self.send_json(429, {"error": "Too many tries. Wait a minute and try again."})
                return
            self.send_json(401, {"error": "Open the signup link and enter your name again."})
            return
        self.send_json(200, view)

    def claim_player(self):
        if limited(self.client_ip()):
            self.send_json(429, {"error": "Too many tries. Wait a minute and try again."})
            return
        body = self.read_json(2000)
        if not isinstance(body, dict):
            self.send_json(400, {"error": "Type your name."})
            return
        name = clean_name(body.get("name"))
        if not name:
            self.send_json(400, {"error": "Type the name you want on the list."})
            return
        phone = clean_phone(body.get("phone") if isinstance(body.get("phone"), str) else "")
        email = clean_email(body.get("email") if isinstance(body.get("email"), str) else "")
        if not phone:
            self.send_json(400, {"error": "Type a phone number with 10 digits."})
            return
        if not email:
            self.send_json(400, {"error": "Type an email address."})
            return
        opt_in = body.get("marketing_opt_in") is True
        with LOCK:
            key = name.lower()
            presented = self.player_token()
            same_phone = False
            if key in STATE["phones"]:
                owner = phone_name_for_token(presented) if presented else ""
                if owner != key:
                    self.send_json(409, {"error": "That name is already on a phone. Ask the counter to reset it."})
                    return
                same_phone = True
                name = STATE["phones"][key].get("name") or name
            event = STATE["event"] if isinstance(STATE["event"], dict) else None
            if event:
                for player in event.get("players") or []:
                    if player["name"].lower() == key:
                        name = player["name"]
                        break
            waiting_row = next((row for row in STATE["waiting"] if row["name"].lower() == key), None)
            # Names from a finished event can sign up for the next one.
            on_roster = (
                bool(event)
                and event.get("phase") != "complete"
                and any(player["name"].lower() == key for player in event.get("players") or [])
            )
            if not on_roster and not waiting_row and len(STATE["waiting"]) >= 200:
                self.send_json(429, {"error": "The list is full. Tell the counter."})
                return
            if same_phone:
                token = STATE["phones"][key]["token"]
            else:
                token = remember_phone(name)
            remember_contact(name, phone, email, opt_in)
            if on_roster:
                status = "roster"
            else:
                status = "waiting"
                if waiting_row:
                    waiting_row["phone"] = phone
                    waiting_row["email"] = email
                else:
                    STATE["waiting"].append({
                        "id": secrets.token_hex(4),
                        "name": name,
                        "phone": phone,
                        "email": email,
                        "at": int(time.time() * 1000),
                    })
            flush()
        self.send_json(200, {"ok": True, "token": token, "status": status, "name": name})

    def report_result(self):
        if limited(self.client_ip()):
            self.send_json(429, {"error": "Too many tries. Wait a minute and try again."})
            return
        token = self.player_token()
        if not token:
            self.send_json(401, {"error": "Open the signup link and enter your name again."})
            return
        body = self.read_json(2000)
        if not isinstance(body, dict):
            self.send_json(400, {"error": "That report did not go through."})
            return
        action = body.get("action")
        if action not in ("win", "draw", "accept", "wrong"):
            self.send_json(400, {"error": "Tap I won, Draw, Accept, or That's wrong."})
            return
        with LOCK:
            name_key = phone_name_for_token(token)
            if not name_key:
                self.send_json(401, {"error": "Open the signup link and enter your name again."})
                return
            event = STATE["event"] if isinstance(STATE["event"], dict) else None
            if not event or event.get("phase") != "swiss" or not event.get("rounds"):
                self.send_json(400, {"error": "There is no open table right now."})
                return
            player = next((item for item in event["players"] if item["name"].lower() == name_key), None)
            if not player:
                self.send_json(400, {"error": "The counter has not added you yet."})
                return
            pairing_round = event["rounds"][-1]
            match = None
            side = None
            for item in pairing_round["pairings"]:
                if item["a"] == player["id"]:
                    match = item
                    side = "a"
                    break
                if item.get("b") == player["id"]:
                    match = item
                    side = "b"
                    break
            if not match:
                self.send_json(400, {"error": "You are not at a table this round."})
                return
            if match.get("bye"):
                self.send_json(400, {"error": "You have a bye this round."})
                return
            if match.get("dispute"):
                self.send_json(409, {"error": "You don't agree. Both of you go to the counter."})
                return
            if match.get("result") and match.get("resultBy") != "players":
                self.send_json(409, {"error": "The counter already set this table."})
                return
            if match.get("resultBy") == "players" and match.get("result"):
                self.send_json(409, {"error": "You both already agreed. Ask the counter to change it."})
                return
            other = "b" if side == "a" else "a"
            claims = match.setdefault("claims", {"a": None, "b": None})
            their = claims.get(other) if isinstance(claims.get(other), dict) else None
            if action == "win":
                code = side
            elif action == "draw":
                code = "draw"
            elif not their:
                self.send_json(400, {"error": "Wait for the other player to mark the result first."})
                return
            elif action == "accept":
                code = their["result"]
            elif their["result"] == "a":
                code = "b"
            elif their["result"] == "b":
                code = "a"
            else:
                code = side
            now = int(time.time() * 1000)
            claims[side] = {"result": code, "at": now}
            resolve_match(match)
            event["updatedAt"] = now
            STATE["eventRev"] = (STATE["eventRev"] or 0) + 1
            flush()
            view = table_for(name_key)
        self.send_json(200, view)

    def reset_phone(self):
        if not self.authorized():
            self.send_json(401, {"error": "This desk key did not work."})
            return
        body = self.read_json(2000)
        if not isinstance(body, dict):
            self.send_json(400, {"error": "Type the player's name."})
            return
        name = clean_name(body.get("name"))
        if not name:
            self.send_json(400, {"error": "Type the player's name."})
            return
        with LOCK:
            STATE["phones"].pop(name.lower(), None)
            flush()
        self.send_json(200, {"ok": True, "name": name})

    def serve_file(self, path):
        # The desk file stays off the public root. /index.html is the same file.
        if path == "/index.html":
            self.send_error(404)
            return
        pages = {
            "/": "signup.html",
            "/signup": "signup.html",
            "/signup.html": "signup.html",
            "/privacy": "privacy.html",
            "/privacy.html": "privacy.html",
            "/desk": "index.html",
            "/desk.html": "index.html",
        }
        if path in pages:
            rel = pages[path]
        else:
            rel = unquote(path).lstrip("/")
        if not rel or rel.startswith(".") or "\\" in rel:
            self.send_error(404)
            return
        candidate = (ROOT / rel).resolve()
        if ROOT not in candidate.parents and candidate != ROOT:
            self.send_error(404)
            return
        if DATA_DIR in candidate.parents or candidate == DATA_DIR:
            self.send_error(404)
            return
        if "server" in candidate.relative_to(ROOT).parts:
            self.send_error(404)
            return
        if not candidate.is_file():
            self.send_error(404)
            return
        kind = STATIC_TYPES.get(candidate.suffix.lower())
        if not kind:
            self.send_error(404)
            return
        data = candidate.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        if candidate.suffix.lower() in (".html", ".js", ".css"):
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def main():
    configure(data_dir_from_env())
    port = int(os.environ.get("PORT", "8787"))
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Grand Line desk: http://127.0.0.1:{port}")
    link = signup_url(port)
    if link.startswith("https://"):
        print(f"Player signup: {link}")
    else:
        print(f"Phone signup on this wifi: {link}")
    server.serve_forever()


if __name__ == "__main__":
    main()
