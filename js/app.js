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
  const SHOP_KEY_NAME = "grand-line-cup-shop-key";
  let shopKey = "";
  let waiting = [];
  let contacts = [];

  let lanLink = "";
  let bookNote = "";
  let eventNote = "";
  let seenRev = 0;
  let eventChain = Promise.resolve();
  let eventRejected = false;
  let eventSending = false;
  let pollStarted = false;
  let pushChain = Promise.resolve();
  let deskEpoch = 0;

  function brand() {
    const src = window.GRAND_LINE || {};
    const shopUrl = String(src.shopUrl || "").trim();
    let host = "";
    try {
      host = shopUrl ? new URL(shopUrl).host.replace(/^www\./, "") : "";
    } catch {
      host = "";
    }
    return {
      shopName: String(src.shopName || "Card shop").trim() || "Card shop",
      shopUrl,
      host,
      eventName: String(src.eventName || "Locals").trim() || "Locals",
      kicker: String(src.kicker || "Organized play").trim() || "Organized play"
    };
  }

  function eventTitle(name) {
    const cleaned = String(name || "").trim();
    if (!cleaned || cleaned === "Grand Line Cup") return brand().eventName;
    return cleaned;
  }

  function qrSvg(text) {
    if (!text || typeof qrcode !== "function") return "";
    try {
      const qr = qrcode(0, "M");
      qr.addData(text);
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
    } catch {
      return "";
    }
  }

  function paintSignupQr() {
    const url = signupLink();
    document.querySelectorAll("[data-qr]").forEach((node) => {
      node.innerHTML = url ? qrSvg(url) : "";
    });
  }

  function defaultEvent() {
    return {
      eventId: uid(),
      eventName: brand().eventName,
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
    state.updatedAt = Date.now();
    state.rev = seenRev;
    localStorage.setItem(EVENT_KEY, JSON.stringify(state));
    pushEvent();
  }

  function saveBook() {
    book.updatedAt = Date.now();
    localStorage.setItem(BOOK_KEY, JSON.stringify(book));
    pushBook();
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
    rebuildRecords();
  }

  function rebuildRecords() {
    for (const p of state.players) {
      p.wins = 0;
      p.losses = 0;
      p.draws = 0;
      p.points = 0;
      p.byes = 0;
      p.opponents = [];
    }
    for (const round of state.rounds || []) {
      for (const match of round.pairings || []) {
        if (!playerById(match.a)) continue;
        if (match.bye || match.result) applyMatchToPlayers(match, false);
      }
    }
    recomputeOmw();
  }

  function normalizeBook() {
    if (!Array.isArray(book.players)) book.players = [];
    if (!Array.isArray(book.entries)) book.entries = [];
    if (!Array.isArray(book.events)) book.events = [];
    book.updatedAt = Number(book.updatedAt) || 0;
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
    seenRev = Number(state.rev) || 0;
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
    found.match.result = result;
    found.match.resultAt = Date.now();
    found.match.resultBy = "desk";
    found.match.claims = { a: null, b: null };
    found.match.dispute = false;
    rebuildRecords();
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

  async function resetPhone(name) {
    if (!shopKey) {
      alert("Connect this desk first.");
      return;
    }
    if (!confirm(`Let ${name} use a new phone?`)) return;
    try {
      const res = await fetch(apiUrl("/api/phone/reset"), {
        method: "POST",
        headers: shopHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ name })
      });
      if (res.status === 401) {
        dropKey();
        return;
      }
      if (!res.ok) alert("The phone was not reset. Try again.");
    } catch {
      alert("Can't reach the shop server.");
    }
  }

  function dropPlayer(id) {
    const p = playerById(id);
    if (!p) return;
    p.dropped = !p.dropped;
    p.droppedAt = Date.now();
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
    state.eventName = eventTitle(name);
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
      alert("That file isn't a credit book.");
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
    const bits = [`<span class="chip">${escapeHtml(eventTitle(state.eventName))}</span>`];
    if (screen === "credit") {
      bits.push(`<span class="chip"><strong>${money(owed)}</strong> outstanding</span>`);
    } else {
      bits.push(`<span class="chip"><strong>${state.players.length}</strong> players</span>`);
      if (state.phase === "setup") bits.push(`<span class="chip">Swiss until one unbeaten player</span>`);
      else if (round) {
        bits.push(`<span class="chip"><strong>${escapeHtml(round.name)}</strong></span>`);
        bits.push(`<span class="chip"><strong>${undefeated().length}</strong> still unbeaten</span>`);
      }
      if (state.phase === "complete") bits.push(`<span class="chip">Champion crowned</span>`);
      if (shopKey && (eventHasWork(state) || seenRev)) {
        bits.push(`<span class="chip">${eventNote === "offline" ? "Round waiting to send" : "Round on the server"}</span>`);
      }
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

  function apiBase() {
    return String(window.GRAND_LINE_API || "").replace(/\/$/, "");
  }

  function apiUrl(path) {
    return `${apiBase()}${path}`;
  }

  function shopHeaders(extra) {
    return { Authorization: `Bearer ${shopKey}`, ...(extra || {}) };
  }

  function dropKey() {
    shopKey = "";
    localStorage.removeItem(SHOP_KEY_NAME);
    waiting = [];
    contacts = [];
    render();
  }

  function pushBook() {
    if (!shopKey) return;
    const snapshot = JSON.parse(JSON.stringify(book));
    pushChain = pushChain.then(() => sendSnapshot(snapshot)).catch(() => {});
  }

  async function sendSnapshot(snapshot) {
    try {
      const res = await fetch(apiUrl("/api/book"), {
        method: "PUT",
        headers: shopHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(snapshot)
      });
      if (res.status === 401) {
        dropKey();
        return;
      }
      if (!res.ok) throw new Error("book");
      const saved = await res.json();
      if ((book.updatedAt || 0) === snapshot.updatedAt) {
        book = saved;
        normalizeBook();
        localStorage.setItem(BOOK_KEY, JSON.stringify(book));
      }
      bookNote = "saved";
    } catch {
      bookNote = "offline";
    }
    const lede = document.getElementById("logLede");
    if (lede) lede.textContent = logLede();
  }

  async function pullBook() {
    try {
      const res = await fetch(apiUrl("/api/book"), { headers: shopHeaders() });
      if (res.status === 401) {
        dropKey();
        return;
      }
      if (!res.ok) return;
      const remote = await res.json();
      const remoteAt = Number(remote.updatedAt) || 0;
      const localAt = Number(book.updatedAt) || 0;
      if (remoteAt > localAt) {
        book = remote;
        normalizeBook();
        localStorage.setItem(BOOK_KEY, JSON.stringify(book));
        bookNote = "saved";
        return;
      }
      if (localAt > remoteAt && (book.entries.length || book.events.length)) pushBook();
    } catch {
      bookNote = "offline";
    }
  }

  function eventHasWork(ev) {
    if (!ev) return false;
    return ev.phase !== "setup" || (ev.players || []).length > 0 || (ev.rounds || []).length > 0 || Boolean(ev.payout);
  }

  function eventDigest(ev) {
    const rounds = (ev.rounds || []).map((round) => ({
      id: round.id,
      pairings: (round.pairings || []).map((match) => [
        match.id,
        match.result || "",
        match.resultAt || 0,
        match.resultBy || "",
        match.dispute ? 1 : 0,
        match.claims?.a?.result || "",
        match.claims?.a?.at || 0,
        match.claims?.b?.result || "",
        match.claims?.b?.at || 0
      ])
    }));
    const players = (ev.players || []).map((player) => [player.id, player.dropped ? 1 : 0]);
    return JSON.stringify({ phase: ev.phase, eventId: ev.eventId, rounds, players });
  }

  function adoptEvent(remote, rev, draw) {
    const viewing = roundViewId;
    state = remote;
    state.rev = rev;
    seenRev = rev;
    normalizeEvent();
    if (!state.rounds.some((round) => round.id === viewing)) roundViewId = null;
    localStorage.setItem(EVENT_KEY, JSON.stringify(state));
    eventNote = "saved";
    if (state.phase === "swiss" && roundComplete(currentRound()) && undefeated().length === 1) {
      finishEvent(undefeated()[0].id);
      return;
    }
    if (draw) render();
    else renderTopbar();
  }

  function pushEvent() {
    if (!shopKey) return;
    eventRejected = false;
    eventChain = eventChain.then(() => sendEvent()).catch(() => {
      eventNote = "offline";
      renderTopbar();
    });
  }

  async function sendEvent() {
    const stamp = state.updatedAt;
    const snapshot = JSON.parse(JSON.stringify(state));
    const baseRev = seenRev;
    eventSending = true;
    try {
      const res = await fetch(apiUrl("/api/event"), {
        method: "PUT",
        headers: shopHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ baseRev, event: snapshot })
      });
      if (res.status === 401) {
        dropKey();
        return;
      }
      if (res.status === 400) {
        eventRejected = true;
        eventNote = "offline";
        renderTopbar();
        return;
      }
      if (!res.ok) throw new Error("event");
      const saved = await res.json();
      if (state.updatedAt !== stamp) {
        seenRev = Number(saved.rev) || seenRev;
        return;
      }
      adoptEvent(saved.event, Number(saved.rev) || 0, eventDigest(saved.event) !== eventDigest(snapshot));
    } catch {
      eventNote = "offline";
      renderTopbar();
    } finally {
      eventSending = false;
    }
  }

  async function pullEvent() {
    if (!shopKey || eventSending || eventRejected) return;
    try {
      const res = await fetch(apiUrl("/api/event"), { headers: shopHeaders() });
      if (res.status === 401) {
        dropKey();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      const remoteRev = Number(data.rev) || 0;
      if (!data.event) {
        if (eventHasWork(state)) pushEvent();
        return;
      }
      if (remoteRev > seenRev) {
        adoptEvent(data.event, remoteRev, true);
        return;
      }
      eventNote = "saved";
    } catch {
      eventNote = "offline";
      renderTopbar();
    }
  }

  function signupLink() {
    if (lanLink) return lanLink;
    if (!location.host || location.protocol === "file:") return "";
    return `${location.origin}/signup.html`;
  }

  function formatPhone(digits) {
    const raw = String(digits || "").replace(/\D/g, "");
    if (raw.length !== 10) return String(digits || "");
    return `${raw.slice(0, 3)}-${raw.slice(3, 6)}-${raw.slice(6)}`;
  }

  function contactLine(row) {
    const bits = [];
    if (row.phone) bits.push(formatPhone(row.phone));
    if (row.email) bits.push(row.email);
    if (!bits.length) return "";
    return `<span class="contact">${escapeHtml(bits.join(" · "))}</span>`;
  }

  function waitingListHtml() {
    if (!waiting.length) return `<li class="empty">Nobody is waiting.</li>`;
    return waiting.map((row) => `
      <li>
        <span class="who-block">
          <span>${escapeHtml(row.name)}</span>
          ${contactLine(row)}
        </span>
        <span class="row-actions">
          ${state.phase === "setup" ? `<button type="button" data-take="${escapeHtml(row.id)}">Add</button>` : `<span class="rec">Next event</span>`}
          <button type="button" class="icon-btn" data-reset-phone="${escapeHtml(row.name)}">New phone</button>
        </span>
      </li>`).join("");
  }

  function contactByName(name) {
    const key = String(name || "").toLowerCase();
    return contacts.find((row) => String(row.name || "").toLowerCase() === key) || null;
  }

  function specialsHtml() {
    const rows = contacts.filter((row) => row.marketing_opt_in === true);
    if (!rows.length) return `<li class="empty">Nobody has opted in for specials.</li>`;
    return rows.map((row) => `
      <li>
        <span class="who-block">
          <span>${escapeHtml(row.name)}</span>
          ${contactLine(row)}
        </span>
      </li>`).join("");
  }

  function contactsBlockHtml() {
    return `
      <h3>Specials list</h3>
      <p class="lede">Only players who ticked the specials box. Everyone else stays off this list. Reply STOP or info@toxicslabstcg.com takes someone off.</p>
      <ul class="player-list" id="contactList">${specialsHtml()}</ul>`;
  }

  function connectBoxHtml() {
    return `
      <section class="panel" id="connectPanel">
        <h3>Connect this desk</h3>
        <p class="lede">Paste the desk key one time. Players never see this key. Phone signups and the credit log then share one book, from any wifi.</p>
        <div class="row">
          <input id="shopKeyInput" type="password" placeholder="Desk key" autocomplete="off" />
          <button type="button" id="saveShopKey">Connect</button>
        </div>
      </section>`;
  }

  function homeScreenNote() {
    return `<p class="lede">On your phone, open this page, tap Share, then Add to Home Screen. It opens like a shop app.</p>`;
  }

  function waitingPanelHtml() {
    if (!shopKey) return connectBoxHtml() + homeScreenNote();
    const link = signupLink();
    return `
      <section class="panel" id="waitingPanel">
        <h3>Phone signup</h3>
        <p class="lede">Players open the link, type their name, phone, and email, and show up here. A no-show can be removed from the roster before round 1. When a game ends, the winner taps the result on that same page. It counts after the other player taps Accept. You can still change any table.</p>
        ${homeScreenNote()}
        <div class="field">
          <div class="row">
            <button type="button" class="secondary" id="copySignup" ${link ? "" : "disabled"}>Copy signup link</button>
          </div>
          <a class="signup-link" id="signupLinkLine" href="${escapeHtml(link)}">${escapeHtml(link)}</a>
          <div class="qr-row">
            <div class="qr-box" data-qr="signup"></div>
            <div>
              <p class="lede">Players point their camera at this code. It opens the same signup link. Hold your phone up until a card is on the counter.</p>
              <button type="button" class="secondary" id="showQr" ${link ? "" : "disabled"}>Show big QR</button>
            </div>
          </div>
        </div>
        <h3>Waiting</h3>
        <ul class="player-list" id="waitingList">${waitingListHtml()}</ul>
        ${contactsBlockHtml()}
      </section>`;
  }

  async function refreshWaiting() {
    if (!shopKey) return;
    const epoch = ++deskEpoch;
    try {
      const res = await fetch(apiUrl("/api/desk"), { headers: shopHeaders() });
      if (epoch !== deskEpoch) return;
      if (res.status === 401) {
        dropKey();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (epoch !== deskEpoch) return;
      waiting = Array.isArray(data.waiting) ? data.waiting : [];
      contacts = Array.isArray(data.contacts) ? data.contacts : [];
      lanLink = data.link || "";
      const list = document.getElementById("waitingList");
      if (list) list.innerHTML = waitingListHtml();
      const contactList = document.getElementById("contactList");
      if (contactList) contactList.innerHTML = specialsHtml();
      const line = document.getElementById("signupLinkLine");
      const shown = signupLink();
      if (line) {
        line.href = shown;
        line.textContent = shown;
        line.hidden = !shown;
      }
      const copy = document.getElementById("copySignup");
      if (copy) copy.disabled = !signupLink();
      const showQr = document.getElementById("showQr");
      if (showQr) showQr.disabled = !signupLink();
      paintSignupQr();
    } catch {
      bookNote = bookNote === "saved" ? bookNote : "offline";
    }
  }

  async function connectDesk() {
    if (!localStorage.getItem(SHOP_KEY_NAME) && !apiBase() && location.protocol !== "file:") {
      try {
        const res = await fetch("/api/local-key");
        if (res.ok) {
          const data = await res.json();
          if (data.shopKey) localStorage.setItem(SHOP_KEY_NAME, data.shopKey);
        }
      } catch {
        // The book on this computer still works.
      }
    }
    shopKey = localStorage.getItem(SHOP_KEY_NAME) || "";
    if (!shopKey) return;
    await pullBook();
    await pullEvent();
    await refreshWaiting();
    if (!pollStarted) {
      pollStarted = true;
      setInterval(() => {
        if (!document.hidden) {
          refreshWaiting();
          pullEvent();
        }
      }, 4000);
    }
    render();
  }

  async function saveShopKey() {
    const input = document.getElementById("shopKeyInput");
    const next = (input?.value || "").trim();
    if (!next) return;
    shopKey = next;
    try {
      const res = await fetch(apiUrl("/api/desk"), { headers: shopHeaders() });
      if (!res.ok) {
        shopKey = "";
        alert("That desk key did not work.");
        return;
      }
      localStorage.setItem(SHOP_KEY_NAME, shopKey);
      await pullBook();
      await pullEvent();
      await refreshWaiting();
      if (!pollStarted) {
        pollStarted = true;
        setInterval(() => {
          if (!document.hidden) {
            refreshWaiting();
            pullEvent();
          }
        }, 4000);
      }
      render();
    } catch {
      shopKey = "";
      alert("Can't reach the clipboard.");
    }
  }

  async function copySignupLink() {
    const link = signupLink();
    if (!link) return;
    const button = document.getElementById("copySignup");
    const html = `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`;
    let copied = false;
    try {
      if (navigator.clipboard?.write && window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([link], { type: "text/plain" }),
            "text/html": new Blob([html], { type: "text/html" })
          })
        ]);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        await navigator.clipboard.writeText(link);
        copied = true;
      } catch {
        const area = document.createElement("textarea");
        area.value = link;
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
    }
    if (button) button.textContent = "Copied";
  }

  async function takeWaiting(id) {
    const row = waiting.find((item) => item.id === id);
    if (!row) return;
    deskEpoch += 1;
    waiting = waiting.filter((item) => item.id !== id);
    const already = state.players.some((player) => player.name.toLowerCase() === row.name.toLowerCase());
    if (!already && state.phase === "setup") addPlayer(row.name);
    else render();
    try {
      await fetch(apiUrl(`/api/waiting/${encodeURIComponent(id)}/take`), { method: "POST", headers: shopHeaders() });
    } catch {
      // The next check puts the name back if the clipboard still has it.
    }
    await refreshWaiting();
  }

  function logLede() {
    if (!shopKey) return "This log is on this phone until you paste the desk key. Then it stays in the shop book.";
    if (bookNote === "offline") return "The last change is still on this computer. It sends to the clipboard when the connection is back.";
    return "Every award, spend, and void stays in this log, including after a new tournament.";
  }

  function creditLogHtml() {
    const rows = book.entries.slice().sort((a, b) => (b.at || 0) - (a.at || 0));
    let awarded = 0;
    let spent = 0;
    for (const entry of book.entries) {
      if (entry.voided) continue;
      if (entry.cents > 0) awarded += entry.cents;
      if (entry.cents < 0) spent += -entry.cents;
    }
    const lines = rows.length ? `<ul class="history">${rows.map((entry) => {
      const name = book.players.find((player) => player.id === entry.playerId)?.name || "Unknown";
      const sign = entry.cents < 0 ? "−" : "+";
      return `<li class="${entry.voided ? "void" : ""}">
        <span><strong>${escapeHtml(name)}</strong> ${sign}${money(Math.abs(entry.cents))} <em>${escapeHtml(entry.note || entry.kind)} · ${escapeHtml(formatWhen(entry.at))}</em></span>
        ${entry.voided ? "<span>Voided</span>" : ""}
      </li>`;
    }).join("")}</ul>` : `<p class="empty">No credit has been posted yet. Award the winners and the line shows up here.</p>`;
    return `
      <section class="panel">
        <h3>Credit log</h3>
        <p class="lede" id="logLede">${escapeHtml(logLede())}</p>
        <div class="stats">
          <div class="stat"><span>Awarded</span><b>${money(awarded)}</b></div>
          <div class="stat"><span>Spent</span><b>${money(spent)}</b></div>
          <div class="stat"><span>Still owed</span><b>${money(outstandingCents())}</b></div>
          <div class="stat"><span>Lines</span><b>${rows.length}</b></div>
        </div>
        ${lines}
      </section>`;
  }

  function setupView() {
    const spec = bandaiFor(Math.max(state.players.length, 4));
    return `
      ${waitingPanelHtml()}
      <section class="panel hero-panel">
        <div>
          <p class="brand-kicker">${escapeHtml(brand().kicker)}</p>
          <h2>Add the players. Pair them like Bandai.</h2>
          <p class="lede">Add names, randomize seating, then run Swiss rounds. Pairings stay random inside the same record. Swiss rounds until only one player is still unbeaten. Store credit stays after the event.</p>
          <div class="field">
            <label for="eventName">Event name</label>
            <input id="eventName" value="${escapeHtml(eventTitle(state.eventName))}" placeholder="Wednesday locals" autocomplete="off" />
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
        <aside class="shop-card">
          <div>
            <small>${escapeHtml(brand().shopName)}</small>
            <div class="stamp">Swiss</div>
            <small>Swiss</small>
          </div>
          <p>Swiss rounds until only one player is still unbeaten. Round 1 is random. After that, same records sit together.</p>
          <div class="bounty">${escapeHtml((brand().host || "LOCALS").toUpperCase())}</div>
        </aside>
      </section>
      <section class="panel layout">
        <div>
          <h3>Roster</h3>
          <p class="lede">Need 4 or more to start. Remove a no-show before round 1. A balance next to a name is credit already in the book.</p>
          <div class="actions">
            <button type="button" id="start" ${state.players.length < 4 ? "disabled" : ""}>Start tournament</button>
            <button type="button" id="clear" class="danger secondary">Clear roster</button>
          </div>
        </div>
        <ol class="player-list">
          ${state.players.length ? state.players.map((p, i) => `
            <li>
              <span class="who-block"><span><span class="tag">${String(i + 1).padStart(2, "0")}</span> ${escapeHtml(p.name)} ${creditLabel(p.bookId)}</span>${contactLine(contactByName(p.name) || {})}</span>
              <span class="row-actions">
                <button type="button" class="icon-btn" data-reset-phone="${escapeHtml(p.name)}">New phone</button>
                <button type="button" class="icon-btn" data-remove="${p.id}">Remove</button>
              </span>
            </li>`).join("") : `<li class="empty">No players yet.</li>`}
        </ol>
      </section>
      <div class="stats">
        <div class="stat"><span>Players</span><b>${state.players.length}</b></div>
        ${state.players.length >= 4 ? `<div class="stat"><span>Expected rounds</span><b>${spec.swiss}</b></div>` : ""}
        <div class="stat"><span>Format</span><b>BO1</b></div>
      </div>
      <section class="panel">
        <h3>Store credit for this event</h3>
        <p class="lede">These are the real dollars. You can change this after the final table. Credit posts only when you tap Award. Per-win credit counts a bye as a win.</p>
        ${prizeEditorHtml()}
      </section>
    `;
  }

  function claimWords(person, claim, side) {
    if (!claim) return "";
    if (claim.result === "draw") return `${escapeHtml(person.name)} says it was a draw.`;
    if (claim.result === side) return `${escapeHtml(person.name)} says they won.`;
    return `${escapeHtml(person.name)} says they lost.`;
  }

  function reportNote(match) {
    if (!match || match.bye) return "";
    const a = playerById(match.a);
    const b = match.b ? playerById(match.b) : null;
    if (!a || !b) return "";
    const ca = match.claims && match.claims.a;
    const cb = match.claims && match.claims.b;
    if (match.dispute || (ca && cb && ca.result !== cb.result)) {
      return `<p class="report-note">They disagree. Set the result here.</p>`;
    }
    if (ca && !cb) return `<p class="report-note">${claimWords(a, ca, "a")} Waiting for ${escapeHtml(b.name)}.</p>`;
    if (cb && !ca) return `<p class="report-note">${claimWords(b, cb, "b")} Waiting for ${escapeHtml(a.name)}.</p>`;
    if (match.resultBy === "players" && match.result) return `<p class="report-note">Both players agreed.</p>`;
    return "";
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
            ${reportNote(m)}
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
              <span class="row-actions">
                <button type="button" class="icon-btn" data-reset-phone="${escapeHtml(p.name)}">New phone</button>
                <button type="button" class="icon-btn" data-drop="${p.id}">${p.dropped ? "Undrop" : "Drop"}</button>
              </span>
            </li>
          `).join("")}
        </ol>
      </div>
    `;
  }

  function completeView() {
    const champ = playerById(state.championId);
    const shop = brand();
    const flavor = (((champ?.wins || 0) + 1) * 100000000).toLocaleString();
    return `
      <section class="poster">
        <div class="dead">${escapeHtml(shop.shopName)} · Champion</div>
        <h2>${escapeHtml(champ?.name || "Champion")}</h2>
        <div class="slab" aria-hidden="true"></div>
        <p>Champion of ${escapeHtml(eventTitle(state.eventName))}</p>
        ${shop.host ? `<p class="poster-host">${escapeHtml(shop.host)}</p>` : ""}
        <div class="bounty">Flavor bounty ${flavor}</div>
      </section>
      <section class="panel" id="payoutPanel">
        <h3>Award store credit</h3>
        <p class="lede">The number on the card is just for show. These dollars go into the book. Dropped players skip placement prizes and still earn per-win credit.</p>
        ${prizeEditorHtml()}
        <div id="payoutPreview">${payoutPreviewHtml()}</div>
      </section>
      ${standingsView()}
      <section class="panel">
        ${contactsBlockHtml()}
      </section>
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
          <p class="lede">${clean.length} still unbeaten · Swiss rounds until only one player is still unbeaten · wins 3 · draws 1</p>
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
          <p class="lede">${money(owed)} still owed. The credit log below is the record of every dollar.</p>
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
      ${shopKey ? "" : connectBoxHtml()}
      ${creditLogHtml()}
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
    paintSignupQr();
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
        state.eventName = t.value.trim() || brand().eventName;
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
        alert("That file isn't a credit book.");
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
      if (e.target.id === "shopKeyInput" && e.key === "Enter") {
        e.preventDefault();
        saveShopKey();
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
      if (t.id === "saveShopKey") {
        saveShopKey();
        return;
      }
      if (t.id === "copySignup") {
        copySignupLink();
        return;
      }
      if (t.id === "showQr") {
        const big = document.getElementById("qrBig");
        const url = signupLink();
        if (big) big.innerHTML = url ? qrSvg(url) : "";
        const title = document.getElementById("qrTitle");
        if (title) title.textContent = brand().eventName;
        const overlay = document.getElementById("qrOverlay");
        if (overlay) overlay.hidden = false;
        return;
      }
      if (t.id === "hideQr") {
        const overlay = document.getElementById("qrOverlay");
        if (overlay) overlay.hidden = true;
        return;
      }
      if (t.dataset.take) {
        takeWaiting(t.dataset.take);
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
      if (t.dataset.resetPhone) {
        resetPhone(t.dataset.resetPhone);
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
          found.match.result = null;
          found.match.resultAt = Date.now();
          found.match.resultBy = null;
          found.match.claims = { a: null, b: null };
          found.match.dispute = false;
          rebuildRecords();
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
  connectDesk();
})();
