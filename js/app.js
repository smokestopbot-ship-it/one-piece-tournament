(() => {
  // The event resets when a tournament ends. The credit book does not.
  const EVENT_KEY = "grand-line-cup-v2";
  const BOOK_KEY = "grand-line-cup-book-v1";
  const DEMO_CREW = [
    "Monkey D. Luffy", "Roronoa Zoro", "Nami", "Usopp", "Sanji", "Tony Tony Chopper",
    "Nico Robin", "Franky", "Brook", "Jinbe", "Trafalgar Law", "Eustass Kid",
    "Portgas D. Ace", "Sabo", "Shanks", "Boa Hancock"
  ];

  const BANDAI = [
    { min: 4, max: 8, swiss: 3 },
    { min: 9, max: 16, swiss: 4 },
    { min: 17, max: 32, swiss: 5 },
    { min: 33, max: 64, swiss: 6 },
    { min: 65, max: 128, swiss: 7 },
    { min: 129, max: 256, swiss: 8 },
    { min: 257, max: 512, swiss: 9 },
    { min: 513, max: 1024, swiss: 10 },
    { min: 1025, max: 2048, swiss: 11 }
  ];

  let state = defaultEvent();
  let book = defaultBook();
  let screen = "desk";
  let tab = "pairings";
  let roundViewId = null;
  let creditQuery = "";
  let creditOpenId = null;
  let refocus = null;
  let timer = { remaining: 30 * 60, running: false, handle: null };

  function defaultEvent() {
    return {
      eventId: uid(),
      eventName: "Grand Line Cup",
      phase: "setup",
      players: [],
      rounds: [],
      swissRounds: 0,
      championId: null,
      startedAt: null,
      prizes: { places: [], perWinCents: 0 },
      payout: null
    };
  }

  function defaultBook() {
    return { players: [], entries: [], events: [] };
  }

  function uid() {
    return Math.random().toString(36).slice(2, 9);
  }

  function saveEvent() {
    localStorage.setItem(EVENT_KEY, JSON.stringify(state));
  }

  function saveBook() {
    localStorage.setItem(BOOK_KEY, JSON.stringify(book));
  }

  function save() {
    saveEvent();
    saveBook();
  }

  function normalizeEvent() {
    state.prizes = {
      places: Array.isArray(state.prizes?.places) ? state.prizes.places.map((n) => Number(n) || 0) : [],
      perWinCents: Number(state.prizes?.perWinCents) || 0
    };
    if (!state.eventId) state.eventId = uid();
    if (!Array.isArray(state.players)) state.players = [];
    if (!Array.isArray(state.rounds)) state.rounds = [];
    if (state.payout && !Array.isArray(state.payout.entryIds)) state.payout = null;
  }

  function normalizeBook() {
    if (!Array.isArray(book.players)) book.players = [];
    if (!Array.isArray(book.entries)) book.entries = [];
    if (!Array.isArray(book.events)) book.events = [];
  }

  function load() {
    try {
      const raw = localStorage.getItem(EVENT_KEY);
      state = raw ? { ...defaultEvent(), ...JSON.parse(raw) } : defaultEvent();
    } catch {
      state = defaultEvent();
    }
    try {
      const raw = localStorage.getItem(BOOK_KEY);
      book = raw ? { ...defaultBook(), ...JSON.parse(raw) } : defaultBook();
    } catch {
      book = defaultBook();
    }
    normalizeEvent();
    normalizeBook();
    let linked = false;
    for (const p of state.players) {
      if (!p.bookId) {
        p.bookId = ensureBookPlayer(p.name).id;
        linked = true;
      }
    }
    if (linked) save();
  }

  function bandaiFor(count) {
    return BANDAI.find((row) => count >= row.min && count <= row.max) || BANDAI[BANDAI.length - 1];
  }

  function shuffle(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function playerById(id) {
    return state.players.find((p) => p.id === id);
  }

  function recordOf(player) {
    return `${player.wins}-${player.losses}${player.draws ? `-${player.draws}` : ""}`;
  }

  function havePlayed(a, b) {
    return state.rounds.some((round) =>
      round.pairings.some((m) => {
        if (m.bye) return false;
        return (m.a === a && m.b === b) || (m.a === b && m.b === a);
      })
    );
  }

  function hadBye(id) {
    return state.rounds.some((round) => round.pairings.some((m) => m.bye && m.a === id));
  }

  function pairAdjacent(group, pairings) {
    const leftover = [...group];
    while (leftover.length > 1) {
      const a = leftover.shift();
      let idx = leftover.findIndex((b) => !havePlayed(a.id, b.id));
      if (idx === -1) idx = 0;
      const b = leftover.splice(idx, 1)[0];
      pairings.push({ id: uid(), table: 0, a: a.id, b: b.id, result: null, bye: false });
    }
    return leftover;
  }

  function pairSwiss() {
    const active = state.players.filter((p) => !p.dropped);
    const byPoints = new Map();
    for (const p of active) {
      const key = p.points;
      if (!byPoints.has(key)) byPoints.set(key, []);
      byPoints.get(key).push(p);
    }
    const levels = [...byPoints.keys()].sort((a, b) => b - a);
    const pairings = [];
    let carry = [];

    levels.forEach((pts, i) => {
      const last = i === levels.length - 1;
      let group = shuffle([...carry, ...byPoints.get(pts)]);
      carry = [];

      if (group.length % 2 === 1) {
        if (last) {
          const native = group.filter((p) => p.points === pts);
          const eligible = (native.length ? native : group).filter((p) => !hadBye(p.id));
          const pool = eligible.length ? eligible : native.length ? native : group;
          const byePlayer = pool[pool.length - 1];
          group = group.filter((p) => p.id !== byePlayer.id);
          pairings.push({ id: uid(), table: "BYE", a: byePlayer.id, b: null, result: "a", bye: true });
        } else {
          carry = [group.pop()];
        }
      }

      pairAdjacent(group, pairings);
    });

    let table = 1;
    pairings.forEach((m) => {
      if (!m.bye) m.table = table++;
    });
    return pairings;
  }

  function undefeated() {
    return state.players.filter((p) => !p.dropped && p.losses === 0 && p.draws === 0);
  }

  function applyMatchToPlayers(match, reverse) {
    const mul = reverse ? -1 : 1;
    const a = playerById(match.a);
    const b = match.b ? playerById(match.b) : null;
    if (match.bye) {
      a.wins += mul;
      a.points += 3 * mul;
      a.byes += mul;
      return;
    }
    if (!b || !match.result) return;
    if (match.result === "draw") {
      a.draws += mul;
      b.draws += mul;
      a.points += 1 * mul;
      b.points += 1 * mul;
    } else {
      const winner = match.result === "a" ? a : b;
      const loser = match.result === "a" ? b : a;
      winner.wins += mul;
      loser.losses += mul;
      winner.points += 3 * mul;
    }
    if (!reverse) {
      a.opponents.push(b.id);
      b.opponents.push(a.id);
    } else {
      a.opponents = a.opponents.filter((id) => id !== b.id);
      b.opponents = b.opponents.filter((id) => id !== a.id);
    }
  }

  function recomputeOmw() {
    for (const p of state.players) {
      if (!p.opponents.length) {
        p.omw = 0;
        continue;
      }
      const values = p.opponents.map((id) => {
        const opp = playerById(id);
        const games = opp.wins + opp.losses + opp.draws;
        const pct = games ? opp.wins / games : 0;
        return Math.max(pct, 1 / 3);
      });
      p.omw = values.reduce((s, n) => s + n, 0) / values.length;
    }
  }

  function standings() {
    recomputeOmw();
    return [...state.players].sort((a, b) => {
      if (a.dropped !== b.dropped) return a.dropped ? 1 : -1;
      if (b.points !== a.points) return b.points - a.points;
      if (b.omw !== a.omw) return b.omw - a.omw;
      if (b.wins !== a.wins) return b.wins - a.wins;
      return a.name.localeCompare(b.name);
    });
  }

  function currentRound() {
    return state.rounds[state.rounds.length - 1] || null;
  }

  function shownRound() {
    if (!roundViewId) return currentRound();
    return state.rounds.find((r) => r.id === roundViewId) || currentRound();
  }

  function roundComplete(round) {
    return round && round.pairings.every((m) => m.result);
  }

  function swissPlayed() {
    return state.rounds.filter((r) => r.kind === "swiss").length;
  }

  function findMatch(matchId) {
    const round = currentRound();
    if (!round) return null;
    const match = round.pairings.find((m) => m.id === matchId);
    return match ? { round, match } : null;
  }

  function setResult(matchId, result) {
    const found = findMatch(matchId);
    if (!found || found.match.bye) return;
    if (found.match.result) applyMatchToPlayers(found.match, true);
    found.match.result = result;
    applyMatchToPlayers(found.match, false);
    recomputeOmw();
    saveEvent();
    if (roundComplete(found.round) && undefeated().length === 1) {
      finishEvent(undefeated()[0].id);
      return;
    }
    render();
  }

  function findBookPlayer(name) {
    const key = name.trim().toLowerCase();
    return book.players.find((p) => p.name.toLowerCase() === key);
  }

  function ensureBookPlayer(name, opts = {}) {
    const clean = name.trim().replace(/\s+/g, " ");
    let found = findBookPlayer(clean);
    if (found) {
      if (!opts.demo) delete found.demo;
      return found;
    }
    found = { id: uid(), name: clean, createdAt: Date.now() };
    if (opts.demo) found.demo = true;
    book.players.push(found);
    return found;
  }

  function addPlayer(name, silent = false, opts = {}) {
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean) return false;
    const existing = findBookPlayer(clean);
    const onRoster = state.players.some((p) =>
      (existing && p.bookId === existing.id) || p.name.toLowerCase() === clean.toLowerCase()
    );
    if (onRoster) {
      if (!silent) alert("That name is already on the roster.");
      return false;
    }
    const bp = ensureBookPlayer(clean, opts);
    state.players.push({
      id: uid(),
      bookId: bp.id,
      name: bp.name,
      wins: 0,
      losses: 0,
      draws: 0,
      points: 0,
      byes: 0,
      omw: 0,
      opponents: [],
      dropped: false
    });
    if (!silent) {
      save();
      refocus = "playerName";
      render();
    }
    return true;
  }

  function removePlayer(id) {
    if (state.phase !== "setup") return;
    state.players = state.players.filter((p) => p.id !== id);
    saveEvent();
    render();
  }

  function dropPlayer(id) {
    const p = playerById(id);
    if (!p) return;
    p.dropped = !p.dropped;
    saveEvent();
    render();
  }

  function startEvent() {
    const n = state.players.filter((p) => !p.dropped).length;
    if (n < 4) {
      alert("Bandai events need at least 4 players.");
      return;
    }
    const spec = bandaiFor(n);
    state.swissRounds = spec.swiss;
    state.phase = "swiss";
    state.startedAt = Date.now();
    startSwissRound();
  }

  function startSwissRound() {
    const pairings = pairSwiss();
    pairings.filter((m) => m.bye).forEach((m) => applyMatchToPlayers(m, false));
    state.rounds.push({
      id: uid(),
      kind: "swiss",
      number: swissPlayed() + 1,
      name: `Swiss Round ${swissPlayed() + 1}`,
      pairings
    });
    recomputeOmw();
    resetTimer();
    roundViewId = null;
    saveEvent();
    tab = "pairings";
    render();
  }

  function nextPhase() {
    const round = currentRound();
    if (!roundComplete(round)) {
      alert("Report every table first.");
      return;
    }
    const clean = undefeated();
    if (clean.length <= 1) {
      finishEvent(clean[0]?.id);
      return;
    }
    startSwissRound();
  }

  function finishEvent(winnerId) {
    const ranked = standings();
    state.championId = winnerId || ranked[0]?.id || null;
    state.phase = "complete";
    stopTimer();
    saveEvent();
    render();
  }

  function archiveCurrent(status) {
    if (!state.rounds.length) return;
    const ranked = standings();
    const champ = state.championId ? playerById(state.championId) : null;
    const snap = {
      id: state.eventId,
      name: state.eventName,
      status,
      startedAt: state.startedAt,
      endedAt: Date.now(),
      championName: champ?.name || null,
      payoutPosted: Boolean(state.payout?.postedAt),
      standings: ranked.map((p, i) => ({
        place: i + 1,
        bookId: p.bookId,
        name: p.name,
        record: recordOf(p),
        points: p.points,
        dropped: Boolean(p.dropped)
      }))
    };
    const idx = book.events.findIndex((e) => e.id === snap.id);
    if (idx >= 0) book.events[idx] = snap;
    else book.events.unshift(snap);
    book.events = book.events.slice(0, 40);
  }

  function resetAll() {
    if (state.phase !== "setup") {
      const ok = confirm("Start a new tournament? This event is saved under Past events. Store credit stays. Prize amounts stay for next time.");
      if (!ok) return;
      archiveCurrent(state.phase === "complete" ? "final" : "incomplete");
    }
    stopTimer();
    const name = state.eventName;
    const prizes = state.prizes;
    state = defaultEvent();
    state.eventName = name || "Grand Line Cup";
    state.prizes = {
      places: [...(prizes?.places || [])],
      perWinCents: prizes?.perWinCents || 0
    };
    roundViewId = null;
    screen = "desk";
    tab = "pairings";
    save();
    render();
  }

  function balanceOf(id) {
    let sum = 0;
    for (const e of book.entries) {
      if (e.playerId === id && !e.voided) sum += Number(e.cents) || 0;
    }
    return sum;
  }

  function outstandingCents() {
    let sum = 0;
    for (const p of book.players) {
      const bal = balanceOf(p.id);
      if (bal > 0) sum += bal;
    }
    return sum;
  }

  function lastActivity(id) {
    let at = 0;
    for (const e of book.entries) {
      if (e.playerId === id && e.at > at) at = e.at;
    }
    const p = book.players.find((player) => player.id === id);
    return Math.max(at, p?.createdAt || 0);
  }

  function money(cents) {
    const neg = cents < 0;
    const text = `$${(Math.abs(cents) / 100).toFixed(2)}`;
    return neg ? `-${text}` : text;
  }

  function dollarField(cents) {
    if (!cents) return "";
    return (cents / 100).toFixed(2);
  }

  function parseDollars(raw, allowZero = false) {
    const text = String(raw ?? "").trim();
    if (!text) return allowZero ? 0 : null;
    if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
    const cents = Math.round(Number(text) * 100);
    if (!Number.isFinite(cents) || cents < 0 || cents > 10000000) return null;
    if (!allowZero && cents === 0) return null;
    return cents;
  }

  function ordinal(n) {
    const s = ["th", "st", "nd", "rd"];
    const v = n % 100;
    return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
  }

  function payoutLocked() {
    return Boolean(state.payout?.postedAt);
  }

  function payoutLines() {
    const ranked = standings();
    let place = 0;
    const lines = [];
    for (const p of ranked) {
      let placeCents = 0;
      let placeNum = null;
      if (!p.dropped) {
        placeNum = place + 1;
        placeCents = state.prizes.places[place] || 0;
        place += 1;
      }
      const winCents = (state.prizes.perWinCents || 0) * (p.wins || 0);
      const total = placeCents + winCents;
      if (total > 0 && p.bookId) {
        lines.push({ player: p, placeNum, placeCents, winCents, total });
      }
    }
    return lines;
  }

  function payoutNote(line) {
    const bits = [];
    if (line.placeCents && line.placeNum) bits.push(ordinal(line.placeNum));
    if (line.winCents) {
      const wins = line.player.wins;
      bits.push(`${wins} win${wins === 1 ? "" : "s"}`);
    }
    return bits.join(" · ") || "Prize";
  }

  function awardCredit() {
    if (payoutLocked()) return;
    const lines = payoutLines();
    if (!lines.length) return;
    const at = Date.now();
    const entryIds = lines.map((line) => {
      const id = uid();
      book.entries.push({
        id,
        playerId: line.player.bookId,
        cents: line.total,
        kind: "prize",
        note: `${state.eventName} · ${payoutNote(line)}`,
        eventName: state.eventName,
        eventId: state.eventId,
        at
      });
      return id;
    });
    state.payout = { postedAt: at, entryIds };
    save();
    render();
  }

  function undoPayout() {
    if (!confirm("Void this payout? Those amounts come back off the balances.")) return;
    const ids = new Set(state.payout?.entryIds || []);
    for (const entry of book.entries) {
      if (ids.has(entry.id)) entry.voided = true;
    }
    state.payout = null;
    save();
    render();
  }

  function adjustCredit(kind) {
    const amountEl = document.getElementById("creditAmount");
    const noteEl = document.getElementById("creditNote");
    const err = document.getElementById("creditError");
    const amount = parseDollars(amountEl?.value, false);
    const player = book.players.find((p) => p.id === creditOpenId);
    if (!player) return;
    if (amount == null) {
      if (err) err.textContent = "Enter a dollar amount like 10 or 10.50.";
      return;
    }
    if (kind === "spend" && amount > balanceOf(player.id)) {
      if (err) err.textContent = `${player.name} has ${money(balanceOf(player.id))}. That spend is more than their balance.`;
      return;
    }
    book.entries.push({
      id: uid(),
      playerId: player.id,
      cents: kind === "spend" ? -amount : amount,
      kind,
      note: (noteEl?.value || "").trim() || (kind === "spend" ? "Spent in store" : "Store credit"),
      eventName: "",
      at: Date.now()
    });
    saveBook();
    render();
  }

  function renameBookPlayer(id) {
    const input = document.getElementById("creditRename");
    const clean = (input?.value || "").trim().replace(/\s+/g, " ");
    const err = document.getElementById("creditError");
    if (!clean) return;
    if (book.players.some((p) => p.id !== id && p.name.toLowerCase() === clean.toLowerCase())) {
      if (err) err.textContent = "That name is already in the book.";
      return;
    }
    const bp = book.players.find((p) => p.id === id);
    if (!bp) return;
    bp.name = clean;
    delete bp.demo;
    for (const p of state.players) {
      if (p.bookId === id) p.name = clean;
    }
    save();
    render();
  }

  function forgetBookPlayer(id) {
    if (state.players.some((p) => p.bookId === id)) return;
    if (book.entries.some((e) => e.playerId === id)) return;
    book.players = book.players.filter((p) => p.id !== id);
    if (creditOpenId === id) creditOpenId = null;
    saveBook();
    render();
  }

  function visibleBookPlayers(query) {
    const q = query.trim().toLowerCase();
    return book.players
      .filter((p) => {
        if (q) return p.name.toLowerCase().includes(q);
        const used = balanceOf(p.id) !== 0 || book.entries.some((e) => e.playerId === p.id && !e.voided);
        return used || !p.demo;
      })
      .map((p) => ({ ...p, balance: balanceOf(p.id) }))
      .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
  }

  function suggestHtml(query) {
    const q = query.trim().toLowerCase();
    const taken = new Set(state.players.map((p) => p.bookId));
    let rows = book.players.filter((p) => !taken.has(p.id) && !p.demo);
    if (q) rows = rows.filter((p) => p.name.toLowerCase().includes(q));
    else {
      rows = rows
        .map((p) => ({ p, last: lastActivity(p.id) }))
        .sort((a, b) => b.last - a.last || a.p.name.localeCompare(b.p.name))
        .map((row) => row.p);
    }
    rows = rows.slice(0, 8);
    if (!rows.length) return "";
    const label = q ? "In the book" : "Regulars";
    return `<p class="suggest-label">${label}</p>` + rows.map((p) => `
      <button type="button" class="suggest-btn" data-use-book="${p.id}">
        <span>${escapeHtml(p.name)}</span>
        <span class="rec">${money(balanceOf(p.id))}</span>
      </button>`).join("");
  }

  function applyPreset(name) {
    if (payoutLocked()) return;
    if (name === "10-5") state.prizes.places = [1000, 500];
    if (name === "15-10-5") state.prizes.places = [1500, 1000, 500];
    if (name === "per-win") state.prizes.perWinCents = 100;
    if (name === "clear") {
      state.prizes.places = [];
      state.prizes.perWinCents = 0;
    }
    saveEvent();
    render();
  }

  function exportBook() {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      book,
      event: state
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `grand-line-book-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function importBook(data) {
    if (!data || data.version !== 1 || !data.book || !Array.isArray(data.book.players) || !Array.isArray(data.book.entries)) {
      alert("That file isn't a Grand Line book.");
      return;
    }
    if (!confirm("Replace the credit book and the open tournament on this device with this file?")) return;
    book = data.book;
    normalizeBook();
    if (data.event && Array.isArray(data.event.players)) {
      state = { ...defaultEvent(), ...data.event };
      normalizeEvent();
    }
    creditOpenId = null;
    save();
    render();
  }

  function pairingsText(round) {
    const lines = [`${state.eventName} · ${round.name}`];
    for (const m of round.pairings) {
      const a = playerById(m.a);
      if (m.bye) {
        lines.push(`Bye: ${a?.name || "Unknown"}`);
        continue;
      }
      const b = playerById(m.b);
      const an = a?.name || "Unknown";
      const bn = b?.name || "Unknown";
      if (m.result === "a") lines.push(`Table ${m.table}: ${an} def. ${bn}`);
      else if (m.result === "b") lines.push(`Table ${m.table}: ${bn} def. ${an}`);
      else if (m.result === "draw") lines.push(`Table ${m.table}: ${an} draw ${bn}`);
      else lines.push(`Table ${m.table}: ${an} vs ${bn}`);
    }
    return lines.join("\n");
  }

  async function copyPairings() {
    const round = shownRound();
    if (!round) return;
    const text = pairingsText(round);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    const btn = document.getElementById("copyPairings");
    if (btn) {
      btn.textContent = "Copied";
      setTimeout(() => {
        if (btn.isConnected) btn.textContent = "Copy pairings";
      }, 1200);
    }
  }

  function resetTimer(seconds = 30 * 60) {
    stopTimer();
    timer.remaining = seconds;
    timer.running = false;
  }

  function stopTimer() {
    if (timer.handle) clearInterval(timer.handle);
    timer.handle = null;
    timer.running = false;
  }

  function toggleTimer() {
    if (!timer.remaining) return;
    if (timer.running) {
      stopTimer();
      render();
      return;
    }
    timer.running = true;
    timer.handle = setInterval(() => {
      timer.remaining = Math.max(0, timer.remaining - 1);
      if (timer.remaining === 0) stopTimer();
      const el = document.getElementById("clock");
      if (el) el.textContent = formatTime(timer.remaining);
    }, 1000);
    render();
  }

  function formatTime(s) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function formatWhen(ts) {
    if (!ts) return "";
    return new Date(ts).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function pct(n) {
    return `${(n * 100).toFixed(1)}%`;
  }

  function creditLabel(bookId) {
    const cents = balanceOf(bookId);
    if (!cents) return "";
    return `<span class="owed">${money(cents)}</span>`;
  }

  function renderChrome() {
    document.querySelectorAll("[data-screen]").forEach((btn) => {
      const on = btn.dataset.screen === screen;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function renderTopbar() {
    const round = currentRound();
    const owed = outstandingCents();
    const bits = [`<span class="chip">${escapeHtml(state.eventName)}</span>`];
    if (screen === "credit") {
      bits.push(`<span class="chip"><strong>${money(owed)}</strong> outstanding</span>`);
    } else {
      bits.push(`<span class="chip"><strong>${state.players.length}</strong> pirates</span>`);
      if (state.phase === "setup") bits.push(`<span class="chip">Swiss until 1 undefeated</span>`);
      else if (round) {
        bits.push(`<span class="chip"><strong>${escapeHtml(round.name)}</strong></span>`);
        bits.push(`<span class="chip"><strong>${undefeated().length}</strong> undefeated</span>`);
      }
      if (state.phase === "complete") bits.push(`<span class="chip">Champion crowned</span>`);
      if (owed) bits.push(`<span class="chip"><strong>${money(owed)}</strong> credit</span>`);
    }
    document.getElementById("topbarMeta").innerHTML = bits.join("");
    renderChrome();
  }

  function prizeEditorHtml() {
    const locked = payoutLocked();
    const places = state.prizes.places;
    return `
      <div class="prize-editor">
        ${places.length ? places.map((cents, i) => `
          <div class="place-row">
            <label for="place-${i}">${ordinal(i + 1)}</label>
            <input id="place-${i}" data-place="${i}" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${dollarField(cents)}" ${locked ? "disabled" : ""} />
            ${locked ? "" : `<button type="button" class="icon-btn" data-remove-place="${i}">Remove</button>`}
          </div>`).join("") : `<p class="lede">No placement prizes yet.</p>`}
        <div class="place-row">
          <label for="perWin">Per win</label>
          <input id="perWin" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${dollarField(state.prizes.perWinCents)}" ${locked ? "disabled" : ""} />
        </div>
        ${locked ? "" : `
          <div class="actions">
            <button type="button" class="secondary" id="addPlace">Add place</button>
            <button type="button" class="secondary" data-preset="10-5">$10 / $5</button>
            <button type="button" class="secondary" data-preset="15-10-5">$15 / $10 / $5</button>
            <button type="button" class="secondary" data-preset="per-win">$1 per win</button>
            <button type="button" class="secondary" data-preset="clear">Clear prizes</button>
          </div>`}
      </div>`;
  }

  function payoutPreviewHtml() {
    if (payoutLocked()) {
      const ids = new Set(state.payout.entryIds || []);
      const entries = book.entries.filter((e) => ids.has(e.id));
      const live = entries.filter((e) => !e.voided);
      const total = live.reduce((s, e) => s + (Number(e.cents) || 0), 0);
      return `
        <p class="lede">Posted ${money(total)} to ${live.length} player${live.length === 1 ? "" : "s"}.</p>
        <ul class="history">
          ${entries.map((e) => {
            const p = book.players.find((player) => player.id === e.playerId);
            return `<li class="${e.voided ? "void" : ""}">
              <span>${escapeHtml(p?.name || "Player")}</span>
              <span>${e.voided ? "Voided" : `${money(e.cents)} · now ${money(balanceOf(e.playerId))}`}</span>
            </li>`;
          }).join("")}
        </ul>
        <div class="actions no-print"><button type="button" class="secondary" id="undoPayout">Undo payout</button></div>`;
    }
    const lines = payoutLines();
    if (!lines.length) {
      return `<p class="lede">Set a place or a per-win amount. Nothing is added until you award it. Ties follow the standings.</p>`;
    }
    const total = lines.reduce((s, line) => s + line.total, 0);
    return `
      <ul class="history">
        ${lines.map((line) => `<li>
          <span>${escapeHtml(line.player.name)} <em>${escapeHtml(payoutNote(line))}</em></span>
          <span>${money(line.total)}</span>
        </li>`).join("")}
      </ul>
      <div class="actions no-print"><button type="button" id="awardCredit">Award ${money(total)}</button></div>`;
  }

  function setupView() {
    const spec = bandaiFor(Math.max(state.players.length, 4));
    return `
      <section class="panel hero-panel">
        <div>
          <p class="brand-kicker">Set sail</p>
          <h2>Log the crew. Pair them like Bandai.</h2>
          <p class="lede">Add names, randomize seating, then run Swiss rounds. Pairings stay random inside the same record. The event ends when one player is still undefeated. Store credit stays after the event.</p>
          <div class="field">
            <label for="eventName">Event name</label>
            <input id="eventName" value="${escapeHtml(state.eventName)}" placeholder="Wednesday locals" autocomplete="off" />
          </div>
          <div class="field">
            <label for="playerName">Add a player</label>
            <div class="row">
              <input id="playerName" placeholder="Name" autocomplete="off" autocapitalize="words" />
              <button type="button" id="addPlayer">Add</button>
            </div>
            <div id="suggest" class="suggest">${suggestHtml("")}</div>
          </div>
          <div class="field">
            <label for="bulk">Or paste a list (one name per line)</label>
            <textarea id="bulk" placeholder="Luffy&#10;Zoro&#10;Nami"></textarea>
          </div>
          <div class="actions">
            <button type="button" id="bulkAdd" class="secondary">Add list</button>
            <button type="button" id="demo" class="secondary">Load 16-player demo</button>
            <button type="button" id="shuffle" class="sea">Randomize seating</button>
          </div>
        </div>
        <aside class="wanted">
          <div>
            <small>WANTED</small>
            <div class="stamp">Pirate King</div>
            <small>DEAD OR ALIVE</small>
          </div>
          <p>Round 1 is random. After that, same records sit together. When only one pirate still has all wins, Swiss ends and standings lock.</p>
          <div class="bounty">SWISS · END AT 1 UNDEFEATED</div>
        </aside>
      </section>
      <section class="panel layout">
        <div>
          <h3>Roster</h3>
          <p class="lede">Need 4 or more to start. A balance next to a name is credit already in the book.</p>
          <div class="actions">
            <button type="button" id="start" ${state.players.length < 4 ? "disabled" : ""}>Start tournament</button>
            <button type="button" id="clear" class="danger secondary">Clear roster</button>
          </div>
        </div>
        <ol class="player-list">
          ${state.players.length ? state.players.map((p, i) => `
            <li>
              <span><span class="tag">${String(i + 1).padStart(2, "0")}</span> ${escapeHtml(p.name)} ${creditLabel(p.bookId)}</span>
              <button type="button" class="icon-btn" data-remove="${p.id}">Remove</button>
            </li>`).join("") : `<li class="empty">No pirates yet.</li>`}
        </ol>
      </section>
      <div class="stats">
        <div class="stat"><span>Players</span><b>${state.players.length}</b></div>
        <div class="stat"><span>Expected rounds</span><b>${spec.swiss}</b></div>
        <div class="stat"><span>Ends at</span><b>1–0</b></div>
        <div class="stat"><span>Format</span><b>BO1</b></div>
      </div>
      <section class="panel">
        <h3>Store credit for this event</h3>
        <p class="lede">Dollars, not the wanted poster. You can change this after the final table. Credit posts only when you tap Award. Per-win credit counts a bye as a win.</p>
        ${prizeEditorHtml()}
      </section>
    `;
  }

  function pairingsView() {
    const round = shownRound();
    const liveRound = currentRound();
    if (!round) return `<p class="empty">No pairings yet.</p>`;
    const live = round.id === liveRound?.id;
    const switcher = state.rounds.length > 1 ? `
      <div class="round-switch">
        ${state.rounds.map((r) => `<button type="button" data-round="${r.id}" class="${r.id === round.id ? "active" : "secondary"}">R${r.number}</button>`).join("")}
      </div>` : "";
    return `
      ${switcher}
      ${live ? "" : `<p class="lede">Viewing an earlier round. Results are locked.</p>`}
      <div class="actions no-print">
        <button type="button" class="secondary" id="copyPairings">Copy pairings</button>
      </div>
      <div class="match-grid">
        ${round.pairings.map((m) => {
          const a = playerById(m.a);
          const b = m.b ? playerById(m.b) : null;
          if (m.bye) {
            return `<article class="match">
              <div class="head"><span>Bye</span><span>+3 points</span></div>
              <div class="seat winner"><span class="who">${escapeHtml(a.name)}</span> <span class="rec">${recordOf(a)}</span></div>
            </article>`;
          }
          const seat = (side, person) => {
            const cls = m.result === side ? "winner" : m.result && m.result !== "draw" ? "loser" : "";
            const inner = `<span class="who">${escapeHtml(person.name)}</span> <span class="rec">${recordOf(person)}</span>`;
            if (!live) return `<div class="seat ${cls}">${inner}</div>`;
            return `<button type="button" class="seat ${cls}" data-win="${m.id}:${side}">${inner}</button>`;
          };
          return `<article class="match">
            <div class="head"><span>Table ${m.table}</span><span>Swiss</span></div>
            ${seat("a", a)}
            ${seat("b", b)}
            ${live ? `<div class="match-tools">
              <button type="button" class="secondary" data-win="${m.id}:draw">Draw</button>
              <button type="button" class="secondary" data-clear="${m.id}">Clear</button>
            </div>` : ""}
          </article>`;
        }).join("")}
      </div>
    `;
  }

  function standingsView() {
    const ranked = standings();
    const done = state.phase === "complete";
    return `
      <div class="panel table-wrap standings-table">
        <table>
          <thead>
            <tr><th>#</th><th>Player</th><th>Record</th><th>Pts</th><th>OMW%</th><th>Credit</th>${done ? "" : "<th></th>"}</tr>
          </thead>
          <tbody>
            ${ranked.map((p, i) => `
              <tr class="${!p.dropped && p.losses === 0 && p.draws === 0 ? "cut" : ""} ${p.dropped ? "dropped" : ""}">
                <td>${i + 1}</td>
                <td>${escapeHtml(p.name)}${state.championId === p.id ? " · Champion" : ""}</td>
                <td>${recordOf(p)}</td>
                <td>${p.points}</td>
                <td>${pct(p.omw)}</td>
                <td>${money(balanceOf(p.bookId))}</td>
                ${done ? "" : `<td><button type="button" class="icon-btn" data-drop="${p.id}">${p.dropped ? "Undrop" : "Drop"}</button></td>`}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <div class="standings-cards">
        ${ranked.map((p, i) => `
          <article class="standing-card ${!p.dropped && p.losses === 0 && p.draws === 0 ? "cut" : ""} ${p.dropped ? "dropped" : ""}">
            <div>
              <b>${i + 1}</b>
              <span>${escapeHtml(p.name)}${state.championId === p.id ? " · Champion" : ""}</span>
              <small>${recordOf(p)} · ${p.points} pts · ${pct(p.omw)} · ${money(balanceOf(p.bookId))}</small>
            </div>
            ${done ? "" : `<button type="button" class="secondary" data-drop="${p.id}">${p.dropped ? "Undrop" : "Drop"}</button>`}
          </article>`).join("")}
      </div>
    `;
  }

  function playersView() {
    return `
      <div class="panel">
        <p class="lede">Drops take effect at the next pairing. Names stay on the standings.</p>
        <ol class="player-list">
          ${state.players.map((p, i) => `
            <li class="${p.dropped ? "dropped" : ""}">
              <span><span class="tag">${String(i + 1).padStart(2, "0")}</span> ${escapeHtml(p.name)} · ${recordOf(p)} ${creditLabel(p.bookId)}</span>
              <button type="button" class="icon-btn" data-drop="${p.id}">${p.dropped ? "Undrop" : "Drop"}</button>
            </li>
          `).join("")}
        </ol>
      </div>
    `;
  }

  function completeView() {
    const champ = playerById(state.championId);
    return `
      <section class="poster">
        <div class="dead">WANTED · DEAD OR ALIVE</div>
        <h2>${escapeHtml(champ?.name || "Champion")}</h2>
        <div class="face"></div>
        <p>Champion of ${escapeHtml(state.eventName)}</p>
        <div class="bounty">฿ ${(((champ?.wins || 0) + 1) * 100000000).toLocaleString()}</div>
      </section>
      <section class="panel" id="payoutPanel">
        <h3>Award store credit</h3>
        <p class="lede">The wanted bounty is flavor. These dollars go into the book. Dropped players skip placement prizes and still earn per-win credit.</p>
        ${prizeEditorHtml()}
        <div id="payoutPreview">${payoutPreviewHtml()}</div>
      </section>
      ${standingsView()}
      <div class="actions no-print">
        <button type="button" id="newEvent" class="danger">New tournament</button>
      </div>
    `;
  }

  function tournamentChrome(inner) {
    const round = currentRound();
    const canAdvance = roundComplete(round);
    const clean = undefeated();
    const nextLabel = clean.length <= 1 ? "Final standings" : "Next round";
    return `
      <div class="toolbar">
        <div>
          <h2>${escapeHtml(round ? round.name : "Tournament")}</h2>
          <p class="lede">${clean.length} undefeated · Swiss ends at 1 · wins 3 · draws 1</p>
        </div>
        <div class="actions">
          <div class="timer" id="clock">${timer.remaining ? formatTime(timer.remaining) : "Untimed"}</div>
          <div class="timer-presets">
            <button type="button" class="secondary" data-minutes="30">30</button>
            <button type="button" class="secondary" data-minutes="35">35</button>
            <button type="button" class="secondary" data-minutes="50">50</button>
          </div>
          ${timer.remaining ? `<button type="button" class="secondary" id="timerBtn">${timer.running ? "Pause" : "Start timer"}</button>` : ""}
          <button type="button" id="nextRound" ${canAdvance ? "" : "disabled"}>${nextLabel}</button>
          <button type="button" class="secondary" data-print>Print</button>
          <button type="button" class="danger secondary" data-reset>Reset</button>
        </div>
      </div>
      <nav class="tabs">
        <button type="button" data-tab="pairings" class="${tab === "pairings" ? "active" : ""}">Pairings</button>
        <button type="button" data-tab="standings" class="${tab === "standings" ? "active" : ""}">Standings</button>
        <button type="button" data-tab="players" class="${tab === "players" ? "active" : ""}">Players</button>
      </nav>
      ${inner}
    `;
  }

  function creditListHtml() {
    const rows = visibleBookPlayers(creditQuery);
    if (!rows.length) {
      return `<p class="empty">${creditQuery ? "No player matches that search." : "No one in the book yet. Add a player here, or start a tournament."}</p>`;
    }
    return rows.map((p) => `
      <button type="button" class="credit-row ${p.id === creditOpenId ? "open" : ""}" data-open-credit="${p.id}">
        <span class="who">${escapeHtml(p.name)}</span>
        <span class="balance ${p.balance ? "" : "zero"}">${money(p.balance)}</span>
      </button>`).join("");
  }

  function creditSheetHtml() {
    const player = book.players.find((p) => p.id === creditOpenId);
    if (!player) return "";
    const history = book.entries.filter((e) => e.playerId === player.id).slice().reverse().slice(0, 20);
    const unused = !book.entries.some((e) => e.playerId === player.id) && !state.players.some((p) => p.bookId === player.id);
    return `
      <section class="sheet" id="creditSheet">
        <div class="sheet-head">
          <div>
            <p class="brand-kicker">Balance</p>
            <div class="sheet-balance">${money(balanceOf(player.id))}</div>
          </div>
          <button type="button" class="secondary" id="closeCredit">Close</button>
        </div>
        <form id="creditForm">
          <div class="field">
            <label for="creditAmount">Amount</label>
            <input id="creditAmount" inputmode="decimal" autocomplete="off" placeholder="10.00" />
          </div>
          <div class="field">
            <label for="creditNote">Note</label>
            <input id="creditNote" autocomplete="off" placeholder="Sleeves, prize, correction" />
          </div>
          <div class="actions">
            <button type="submit" id="creditAward">Award</button>
            <button type="button" class="secondary" id="creditSpend">Spend</button>
          </div>
          <p id="creditError" class="error" role="status"></p>
        </form>
        <div class="field">
          <label for="creditRename">Name</label>
          <div class="row">
            <input id="creditRename" value="${escapeHtml(player.name)}" autocomplete="off" autocapitalize="words" />
            <button type="button" class="secondary" id="renameCredit">Save name</button>
          </div>
        </div>
        ${unused ? `<div class="actions"><button type="button" class="danger secondary" id="forgetCredit">Remove from book</button></div>` : ""}
        <h3>History</h3>
        ${history.length ? `<ul class="history">
          ${history.map((e) => `<li class="${e.voided ? "void" : ""}">
            <span>${e.cents < 0 ? "−" : "+"}${money(Math.abs(e.cents))} <em>${escapeHtml(e.note || e.kind)} · ${escapeHtml(formatWhen(e.at))}</em></span>
            ${e.voided ? `<span>Voided</span>` : `<button type="button" class="icon-btn" data-void="${e.id}">Void</button>`}
          </li>`).join("")}
        </ul>` : `<p class="lede">No credit yet.</p>`}
      </section>`;
  }

  function eventsHtml() {
    if (!book.events.length) return "";
    return `
      <section class="panel">
        <h3>Past events</h3>
        <div class="event-list">
          ${book.events.slice(0, 12).map((ev) => `
            <article class="event-card">
              <header>
                <strong>${escapeHtml(ev.name)}</strong>
                <span>${escapeHtml(formatWhen(ev.endedAt))}</span>
              </header>
              <p>${ev.championName ? `Champion ${escapeHtml(ev.championName)}` : "No champion"} · ${ev.status === "final" ? "Final" : "Incomplete"}${ev.payoutPosted ? " · credit posted" : ""}</p>
              <ol>
                ${(ev.standings || []).slice(0, 8).map((s) => `<li><span>${escapeHtml(s.name)}</span><span>${escapeHtml(s.record)} · ${s.points} pts</span></li>`).join("")}
              </ol>
            </article>`).join("")}
        </div>
      </section>`;
  }

  function creditView() {
    const owed = outstandingCents();
    return `
      <div class="toolbar">
        <div>
          <h2>Store credit</h2>
          <p class="lede">${money(owed)} outstanding. This book stays on this device when you start a new tournament. Save the file to open the same book on a phone.</p>
        </div>
        <div class="actions">
          <button type="button" id="exportBook">Save book file</button>
          <button type="button" class="secondary" id="importBook">Load book file</button>
          <input id="importFile" type="file" accept="application/json,.json" hidden />
        </div>
      </div>
      <section class="panel">
        <div class="field">
          <label for="creditSearch">Find a player</label>
          <input id="creditSearch" value="${escapeHtml(creditQuery)}" placeholder="Search the book" autocomplete="off" />
        </div>
        <div class="field">
          <label for="bookName">Add someone who isn't playing</label>
          <div class="row">
            <input id="bookName" placeholder="Name" autocomplete="off" autocapitalize="words" />
            <button type="button" id="addBookPlayer">Add</button>
          </div>
        </div>
        ${creditSheetHtml()}
        <div id="creditList" class="credit-list">${creditListHtml()}</div>
      </section>
      ${eventsHtml()}
    `;
  }

  function viewHtml() {
    if (screen === "credit") return creditView();
    if (state.phase === "setup") return setupView();
    if (state.phase === "complete") return completeView();
    const views = { pairings: pairingsView, standings: standingsView, players: playersView };
    return tournamentChrome((views[tab] || pairingsView)());
  }

  function render() {
    const y = window.scrollY;
    renderTopbar();
    document.getElementById("app").innerHTML = viewHtml();
    if (refocus) {
      const el = document.getElementById(refocus);
      refocus = null;
      if (el) {
        el.focus();
        return;
      }
    }
    window.scrollTo(0, y);
  }

  function refreshPayoutPreview() {
    const el = document.getElementById("payoutPreview");
    if (el) el.innerHTML = payoutPreviewHtml();
  }

  function bindOnce() {
    document.body.addEventListener("input", (e) => {
      const t = e.target;
      if (t.id === "eventName") {
        state.eventName = t.value.trim() || "Grand Line Cup";
        saveEvent();
        renderTopbar();
        return;
      }
      if (t.id === "playerName") {
        const box = document.getElementById("suggest");
        if (box) box.innerHTML = suggestHtml(t.value);
        return;
      }
      if (t.id === "creditSearch") {
        creditQuery = t.value;
        const list = document.getElementById("creditList");
        if (list) list.innerHTML = creditListHtml();
        return;
      }
      if (t.dataset.place !== undefined) {
        const cents = parseDollars(t.value, true);
        if (cents == null) return;
        state.prizes.places[Number(t.dataset.place)] = cents;
        saveEvent();
        refreshPayoutPreview();
        return;
      }
      if (t.id === "perWin") {
        const cents = parseDollars(t.value, true);
        if (cents == null) return;
        state.prizes.perWinCents = cents;
        saveEvent();
        refreshPayoutPreview();
      }
    });

    document.body.addEventListener("submit", (e) => {
      if (e.target.id !== "creditForm") return;
      e.preventDefault();
      adjustCredit("award");
    });

    document.body.addEventListener("change", async (e) => {
      if (e.target.id !== "importFile") return;
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        importBook(JSON.parse(await file.text()));
      } catch {
        alert("That file isn't a Grand Line book.");
      }
    });

    document.body.addEventListener("keydown", (e) => {
      if (e.target.id === "playerName" && e.key === "Enter") {
        e.preventDefault();
        addPlayer(e.target.value);
      }
      if (e.target.id === "bookName" && e.key === "Enter") {
        e.preventDefault();
        document.getElementById("addBookPlayer")?.click();
      }
    });

    document.body.addEventListener("click", (e) => {
      const t = e.target.closest("button");
      if (!t) return;
      if (t.dataset.screen) {
        screen = t.dataset.screen;
        render();
        return;
      }
      if (t.id === "addPlayer") {
        addPlayer(document.getElementById("playerName").value);
        return;
      }
      if (t.id === "bulkAdd") {
        document.getElementById("bulk").value.split("\n").forEach((line) => addPlayer(line, true));
        document.getElementById("bulk").value = "";
        save();
        render();
        return;
      }
      if (t.id === "demo") {
        if (state.players.length) return;
        DEMO_CREW.forEach((name) => addPlayer(name, true, { demo: true }));
        save();
        render();
        return;
      }
      if (t.id === "shuffle") {
        state.players = shuffle(state.players);
        saveEvent();
        render();
        return;
      }
      if (t.id === "start") {
        startEvent();
        return;
      }
      if (t.id === "clear") {
        if (confirm("Clear the roster? Store credit stays.")) {
          state.players = [];
          saveEvent();
          render();
        }
        return;
      }
      if (t.id === "nextRound") {
        nextPhase();
        return;
      }
      if (t.id === "timerBtn") {
        toggleTimer();
        return;
      }
      if (t.id === "copyPairings") {
        copyPairings();
        return;
      }
      if (t.id === "newEvent" || t.hasAttribute("data-reset")) {
        resetAll();
        return;
      }
      if (t.hasAttribute("data-print")) {
        window.print();
        return;
      }
      if (t.dataset.tab) {
        tab = t.dataset.tab;
        render();
        return;
      }
      if (t.dataset.round) {
        roundViewId = t.dataset.round;
        render();
        return;
      }
      if (t.dataset.minutes) {
        resetTimer(Number(t.dataset.minutes) * 60);
        render();
        return;
      }
      if (t.dataset.remove) {
        removePlayer(t.dataset.remove);
        return;
      }
      if (t.dataset.drop) {
        dropPlayer(t.dataset.drop);
        return;
      }
      if (t.dataset.win) {
        const [id, result] = t.dataset.win.split(":");
        setResult(id, result);
        return;
      }
      if (t.dataset.clear) {
        const found = findMatch(t.dataset.clear);
        if (found?.match.result && !found.match.bye) {
          applyMatchToPlayers(found.match, true);
          found.match.result = null;
          recomputeOmw();
          saveEvent();
          render();
        }
        return;
      }
      if (t.id === "addPlace") {
        state.prizes.places.push(0);
        saveEvent();
        refocus = `place-${state.prizes.places.length - 1}`;
        render();
        return;
      }
      if (t.dataset.removePlace !== undefined) {
        state.prizes.places.splice(Number(t.dataset.removePlace), 1);
        saveEvent();
        render();
        return;
      }
      if (t.dataset.preset) {
        applyPreset(t.dataset.preset);
        return;
      }
      if (t.id === "awardCredit") {
        awardCredit();
        return;
      }
      if (t.id === "undoPayout") {
        undoPayout();
        return;
      }
      if (t.dataset.useBook) {
        const bp = book.players.find((p) => p.id === t.dataset.useBook);
        if (bp) addPlayer(bp.name);
        return;
      }
      if (t.id === "exportBook") {
        exportBook();
        return;
      }
      if (t.id === "importBook") {
        document.getElementById("importFile")?.click();
        return;
      }
      if (t.dataset.openCredit) {
        creditOpenId = t.dataset.openCredit === creditOpenId ? null : t.dataset.openCredit;
        render();
        if (creditOpenId) document.getElementById("creditSheet")?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (t.id === "closeCredit") {
        creditOpenId = null;
        render();
        return;
      }
      if (t.id === "creditSpend") {
        adjustCredit("spend");
        return;
      }
      if (t.id === "renameCredit") {
        renameBookPlayer(creditOpenId);
        return;
      }
      if (t.id === "forgetCredit") {
        forgetBookPlayer(creditOpenId);
        return;
      }
      if (t.id === "addBookPlayer") {
        const input = document.getElementById("bookName");
        const clean = (input?.value || "").trim().replace(/\s+/g, " ");
        if (!clean) return;
        const bp = ensureBookPlayer(clean);
        creditOpenId = bp.id;
        creditQuery = "";
        saveBook();
        render();
        return;
      }
      if (t.dataset.void) {
        const entry = book.entries.find((item) => item.id === t.dataset.void);
        if (!entry || entry.voided) return;
        entry.voided = true;
        saveBook();
        render();
      }
    });
  }

  load();
  bindOnce();
  render();
})();
