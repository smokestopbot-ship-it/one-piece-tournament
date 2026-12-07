(() => {
  const STORAGE_KEY = "grand-line-cup-v2";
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

  let state = defaultState();
  let tab = "pairings";
  let timer = { remaining: 30 * 60, running: false, handle: null };

  function defaultState() {
    return {
      eventName: "Grand Line Cup",
      phase: "setup",
      players: [],
      rounds: [],
      swissRounds: 0,
      championId: null,
      startedAt: null
    };
  }

  function uid() {
    return Math.random().toString(36).slice(2, 9);
  }

  function save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) state = { ...defaultState(), ...JSON.parse(raw) };
    } catch {
      state = defaultState();
    }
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
    save();
    if (roundComplete(found.round) && undefeated().length === 1) {
      finishEvent(undefeated()[0].id);
      return;
    }
    render();
  }

  function addPlayer(name, silent = false) {
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean) return false;
    if (state.players.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      if (!silent) alert("That name is already on the roster.");
      return false;
    }
    state.players.push({
      id: uid(),
      name: clean,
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
      render();
    }
    return true;
  }

  function removePlayer(id) {
    if (state.phase !== "setup") return;
    state.players = state.players.filter((p) => p.id !== id);
    save();
    render();
  }

  function dropPlayer(id) {
    const p = playerById(id);
    if (!p) return;
    p.dropped = !p.dropped;
    save();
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
    save();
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
    state.championId = winnerId || ranked[0].id;
    state.phase = "complete";
    save();
    render();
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

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function pct(n) {
    return `${(n * 100).toFixed(1)}%`;
  }

  function renderTopbar() {
    const round = currentRound();
    const bits = [
      `<span class="chip">${escapeHtml(state.eventName)}</span>`,
      `<span class="chip"><strong>${state.players.length}</strong> pirates</span>`
    ];
    if (state.phase === "setup") {
      bits.push(`<span class="chip">Swiss until 1 undefeated</span>`);
    } else if (round) {
      bits.push(`<span class="chip"><strong>${escapeHtml(round.name)}</strong></span>`);
      bits.push(`<span class="chip"><strong>${undefeated().length}</strong> undefeated</span>`);
    }
    if (state.phase === "complete") bits.push(`<span class="chip">Champion crowned</span>`);
    document.getElementById("topbarMeta").innerHTML = bits.join("");
  }

  function setupView() {
    const spec = bandaiFor(Math.max(state.players.length, 4));
    return `
      <section class="panel hero-panel">
        <div>
          <p class="brand-kicker">Set sail</p>
          <h2>Log the crew. Pair them like Bandai.</h2>
          <p class="lede">Add names, randomize seating, then run Swiss rounds. Pairings stay random inside the same record. The event ends the moment one player is still undefeated.</p>
          <div class="field">
            <label for="eventName">Event name</label>
            <input id="eventName" value="${escapeHtml(state.eventName)}" placeholder="Store Championship · East Blue" />
          </div>
          <div class="field">
            <label for="playerName">Add a player</label>
            <div class="row">
              <input id="playerName" placeholder="Name" autofocus />
              <button id="addPlayer">Add</button>
            </div>
          </div>
          <div class="field">
            <label for="bulk">Or paste a list (one name per line)</label>
            <textarea id="bulk" placeholder="Luffy&#10;Zoro&#10;Nami"></textarea>
          </div>
          <div class="actions">
            <button id="bulkAdd" class="secondary">Add list</button>
            <button id="demo" class="secondary">Load 16-player demo</button>
            <button id="shuffle" class="sea">Randomize seating</button>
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
      <div class="stats">
        <div class="stat"><span>Players</span><b>${state.players.length}</b></div>
        <div class="stat"><span>Expected rounds</span><b>${spec.swiss}</b></div>
        <div class="stat"><span>Ends at</span><b>1–0</b></div>
        <div class="stat"><span>Format</span><b>BO1</b></div>
      </div>
      <section class="panel layout">
        <div>
          <h3>Roster</h3>
          <p class="lede">Need 4 or more to start. Swiss keeps going until one player is undefeated.</p>
          <div class="actions">
            <button id="start" ${state.players.length < 4 ? "disabled" : ""}>Start tournament</button>
            <button id="clear" class="danger secondary">Clear roster</button>
          </div>
        </div>
        <ol class="player-list">
          ${state.players.length ? state.players.map((p, i) => `
            <li>
              <span><span class="tag">${String(i + 1).padStart(2, "0")}</span> ${escapeHtml(p.name)}</span>
              <button class="icon-btn" data-remove="${p.id}">Remove</button>
            </li>`).join("") : `<li class="empty">No pirates yet.</li>`}
        </ol>
      </section>
    `;
  }

  function pairingsView() {
    const round = currentRound();
    if (!round) return `<p class="empty">No pairings yet.</p>`;
    return `
      <div class="match-grid">
        ${round.pairings.map((m) => {
          const a = playerById(m.a);
          const b = m.b ? playerById(m.b) : null;
          if (m.bye) {
            return `<article class="match">
              <div class="head"><span>Bye</span><span>+3 points</span></div>
              <div class="seat winner">${escapeHtml(a.name)} <span class="rec">${recordOf(a)}</span></div>
            </article>`;
          }
          return `<article class="match">
            <div class="head"><span>Table ${m.table}</span><span>Swiss</span></div>
            <button class="seat ${m.result === "a" ? "winner" : m.result === "b" ? "loser" : ""}" data-win="${m.id}:a">
              ${escapeHtml(a.name)} <span class="rec">${recordOf(a)}</span>
            </button>
            <button class="seat ${m.result === "b" ? "winner" : m.result === "a" ? "loser" : ""}" data-win="${m.id}:b">
              ${escapeHtml(b.name)} <span class="rec">${recordOf(b)}</span>
            </button>
            <div class="match-tools">
              <button class="secondary" data-win="${m.id}:draw">Draw</button>
              <button class="secondary" data-clear="${m.id}">Clear</button>
            </div>
          </article>`;
        }).join("")}
      </div>
    `;
  }

  function standingsView() {
    const ranked = standings();
    const done = state.phase === "complete";
    return `
      <div class="panel">
        <table>
          <thead>
            <tr><th>#</th><th>Player</th><th>Record</th><th>Pts</th><th>OMW%</th>${done ? "" : "<th></th>"}</tr>
          </thead>
          <tbody>
            ${ranked.map((p, i) => `
              <tr class="${!p.dropped && p.losses === 0 && p.draws === 0 ? "cut" : ""} ${p.dropped ? "dropped" : ""}">
                <td>${i + 1}</td>
                <td>${escapeHtml(p.name)}${state.championId === p.id ? " · Champion" : ""}</td>
                <td>${recordOf(p)}</td>
                <td>${p.points}</td>
                <td>${pct(p.omw)}</td>
                ${done ? "" : `<td><button class="icon-btn" data-drop="${p.id}">${p.dropped ? "Undrop" : "Drop"}</button></td>`}
              </tr>
            `).join("")}
          </tbody>
        </table>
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
              <span><span class="tag">${String(i + 1).padStart(2, "0")}</span> ${escapeHtml(p.name)} · ${recordOf(p)}</span>
              <button class="icon-btn" data-drop="${p.id}">${p.dropped ? "Undrop" : "Drop"}</button>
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
        <h2>${escapeHtml(champ.name)}</h2>
        <div class="face"></div>
        <p>Champion of ${escapeHtml(state.eventName)}</p>
        <div class="bounty">฿ ${((champ.wins + 1) * 100000000).toLocaleString()}</div>
      </section>
      ${standingsView()}
      <div class="actions">
        <button id="newEvent" class="danger">New tournament</button>
      </div>
    `;
  }

  function tournamentChrome(inner) {
    const round = currentRound();
    const canAdvance = roundComplete(round);
    const clean = undefeated();
    const nextLabel = clean.length <= 1 ? "Show standings" : "Pair next Swiss round";
    return `
      <div class="toolbar">
        <div>
          <h2>${escapeHtml(round ? round.name : "Tournament")}</h2>
          <p class="lede">${clean.length} undefeated · Swiss ends at 1 · wins 3 · draws 1</p>
        </div>
        <div class="actions">
          <div class="timer" id="clock">${timer.remaining ? formatTime(timer.remaining) : "Untimed"}</div>
          ${timer.remaining ? `<button class="secondary" id="timerBtn">${timer.running ? "Pause" : "Start timer"}</button>` : ""}
          <button id="nextRound" ${canAdvance ? "" : "disabled"}>${nextLabel}</button>
          <button class="secondary" data-print>Print</button>
          <button class="danger secondary" data-reset>Reset</button>
        </div>
      </div>
      <nav class="tabs">
        <button data-tab="pairings" class="${tab === "pairings" ? "active" : ""}">Pairings</button>
        <button data-tab="standings" class="${tab === "standings" ? "active" : ""}">Standings</button>
        <button data-tab="players" class="${tab === "players" ? "active" : ""}">Players</button>
      </nav>
      ${inner}
    `;
  }

  function render() {
    renderTopbar();
    const root = document.getElementById("app");
    if (state.phase === "setup") {
      root.innerHTML = setupView();
      return;
    }
    if (state.phase === "complete") {
      root.innerHTML = completeView();
      return;
    }
    const views = { pairings: pairingsView, standings: standingsView, players: playersView };
    root.innerHTML = tournamentChrome((views[tab] || pairingsView)());
  }

  function resetAll() {
    if (state.phase !== "setup" && !confirm("Start a new tournament? Current results will be wiped.")) return;
    stopTimer();
    state = defaultState();
    tab = "pairings";
    save();
    render();
  }

  function bindOnce() {
    const app = document.getElementById("app");

    app.addEventListener("input", (e) => {
      if (e.target.id === "eventName") {
        state.eventName = e.target.value || "Grand Line Cup";
        save();
        renderTopbar();
      }
    });

    app.addEventListener("keydown", (e) => {
      if (e.target.id === "playerName" && e.key === "Enter") {
        addPlayer(e.target.value);
      }
    });

    app.addEventListener("click", (e) => {
      const t = e.target.closest("button");
      if (!t) return;
      if (t.id === "addPlayer") {
        const input = document.getElementById("playerName");
        addPlayer(input.value);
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
        DEMO_CREW.forEach((name) => addPlayer(name, true));
        save();
        render();
        return;
      }
      if (t.id === "shuffle") {
        state.players = shuffle(state.players);
        save();
        render();
        return;
      }
      if (t.id === "start") {
        startEvent();
        return;
      }
      if (t.id === "clear") {
        if (confirm("Clear the whole roster?")) {
          state.players = [];
          save();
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
        if (found?.match.result) {
          applyMatchToPlayers(found.match, true);
          found.match.result = null;
          recomputeOmw();
          save();
          render();
        }
      }
    });
  }

  load();
  bindOnce();
  render();
})();
