/* Dream Team Auction — all state lives in localStorage; no server needed. */
(() => {
  "use strict";

  const STORAGE_KEY = "dreamTeamAuction.v1";
  const COLORS = ["#3ddc84", "#4dabf7", "#f5c542", "#ff6b6b", "#c084fc", "#ff9f43", "#2dd4bf", "#f472b6", "#a3e635", "#94a3b8", "#fb7185", "#60a5fa"];
  const POS_GROUP = { GK: "GK", CB: "DEF", LB: "DEF", RB: "DEF", LWB: "DEF", RWB: "DEF", CDM: "MID", CM: "MID", CAM: "MID", LM: "MID", RM: "MID", LW: "FWD", RW: "FWD", CF: "FWD", ST: "FWD" };
  const GROUP_ORDER = ["GK", "DEF", "MID", "FWD"];
  const GROUP_NAME = { GK: "Goalkeepers", DEF: "Defenders", MID: "Midfielders", FWD: "Forwards" };
  const POS_ORDER = ["GK", "RB", "RWB", "CB", "LB", "LWB", "CDM", "CM", "RM", "LM", "CAM", "RW", "LW", "CF", "ST"];

  const DEFAULT_SETTINGS = { budget: 100, startPrice: 2, increment: 0.5, minSquad: 18, maxSquad: 0 };

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => (Math.round(n * 100) / 100).toString();
  const uid = () => Math.random().toString(36).slice(2, 10);
  const groupOf = (pos) => POS_GROUP[pos] || "MID";

  function buildDefaultPlayers() {
    return (window.DEFAULT_PLAYERS || []).map(([name, pos, club, nation, ovr], i) => ({ id: "p" + i, name, pos, club, nation, ovr }));
  }

  function freshState() {
    return {
      settings: { ...DEFAULT_SETTINGS },
      managers: [],
      players: buildDefaultPlayers(),
      sales: [],        // {playerId, managerId, price}
      passed: [],       // playerIds that went unsold
      current: null,    // {playerId, bid, leader, history:[{managerId, amount}]}
      nominator: 0,
      log: [],
    };
  }

  let state = load();
  let undoStack = [];

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        s.settings = { ...DEFAULT_SETTINGS, ...s.settings };
        return { ...freshState(), ...s };
      }
    } catch (e) { console.warn("Could not load saved state", e); }
    return freshState();
  }
  function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  function checkpoint() {
    undoStack.push(JSON.stringify(state));
    if (undoStack.length > 100) undoStack.shift();
  }
  function commit() { save(); render(); }

  // ---------- Derived data ----------
  const playerById = (id) => state.players.find((p) => p.id === id);
  const managerById = (id) => state.managers.find((m) => m.id === id);
  const soldMap = () => new Map(state.sales.map((s) => [s.playerId, s]));

  function managerStats(m) {
    const S = state.settings;
    const sales = state.sales.filter((s) => s.managerId === m.id);
    const spent = sales.reduce((a, s) => a + s.price, 0);
    const count = sales.length;
    const remaining = S.budget - spent;
    // Money that must stay reserved so every remaining required slot can be filled at the starting price.
    const slotsAfterThis = Math.max(0, S.minSquad - count - 1);
    const maxBid = remaining - slotsAfterThis * S.startPrice;
    const full = S.maxSquad > 0 && count >= S.maxSquad;
    return { sales, spent, count, remaining, maxBid: full ? 0 : maxBid, full, needs: Math.max(0, S.minSquad - count) };
  }

  function nextBidAmount() {
    const c = state.current;
    if (!c) return null;
    return c.bid == null ? state.settings.startPrice : c.bid + state.settings.increment;
  }

  function canBid(m, amount) {
    const c = state.current;
    if (!c) return { ok: false, why: "No player on the block" };
    if (c.leader === m.id) return { ok: false, why: "Already leading" };
    const st = managerStats(m);
    if (st.full) return { ok: false, why: "Squad full" };
    if (amount > st.maxBid + 1e-9) return { ok: false, why: `Max bid ${fmt(Math.max(0, st.maxBid))}` };
    return { ok: true };
  }

  function validAmount(amount) {
    const S = state.settings;
    const steps = (amount - S.startPrice) / S.increment;
    return amount >= S.startPrice && Math.abs(steps - Math.round(steps)) < 1e-9;
  }

  function availablePlayers() {
    const sold = soldMap();
    const onBlock = state.current?.playerId;
    return state.players.filter((p) => !sold.has(p.id) && p.id !== onBlock);
  }

  function activeNominators() {
    return state.managers.filter((m) => {
      const st = managerStats(m);
      return !st.full && st.remaining >= state.settings.startPrice;
    });
  }
  function currentNominator() {
    const list = activeNominators();
    if (!list.length) return null;
    return list[state.nominator % list.length];
  }

  function auctionComplete() {
    return state.managers.length >= 2 && state.managers.every((m) => managerStats(m).count >= state.settings.minSquad);
  }

  function addLog(html) { state.log.unshift(html); state.log = state.log.slice(0, 300); }

  // ---------- Actions ----------
  function nominate(playerId) {
    if (state.managers.length < 2) return toast("Add at least two managers in Setup first.", true);
    if (state.current) return toast("Finish the current lot first (sell or pass).", true);
    const p = playerById(playerId);
    if (!p) return;
    checkpoint();
    state.current = { playerId, bid: null, leader: null, history: [] };
    state.passed = state.passed.filter((id) => id !== playerId);
    const nom = currentNominator();
    addLog(`<b>${esc(p.name)}</b> nominated${nom ? ` by ${esc(nom.name)}` : ""}`);
    commit();
    showView("auction");
  }

  function placeBid(managerId, amount) {
    const m = managerById(managerId);
    const c = state.current;
    if (!m || !c) return;
    amount = Number(amount);
    const min = nextBidAmount();
    if (!Number.isFinite(amount) || !validAmount(amount)) return toast(`Bids go up in steps of ${fmt(state.settings.increment)}.`, true);
    if (amount < min - 1e-9) return toast(`Bid must be at least ${fmt(min)}.`, true);
    const chk = canBid(m, amount);
    if (!chk.ok) return toast(`${m.name}: ${chk.why}`, true);
    checkpoint();
    c.bid = amount;
    c.leader = m.id;
    c.history.push({ managerId: m.id, amount });
    commit();
    const amt = $(".bid-display .amount");
    if (amt) amt.classList.add("pop");
  }

  function sell() {
    const c = state.current;
    if (!c || c.leader == null) return toast("No bids yet. Pass the player instead.", true);
    checkpoint();
    const p = playerById(c.playerId), m = managerById(c.leader);
    state.sales.push({ playerId: c.playerId, managerId: c.leader, price: c.bid });
    addLog(`🔨 <b>${esc(p.name)}</b> sold to <b>${esc(m.name)}</b> for <b>${fmt(c.bid)}</b>`);
    state.current = null;
    state.nominator++;
    commit();
    toast(`${p.name} → ${m.name} for ${fmt(c.bid)}`);
  }

  function passLot() {
    const c = state.current;
    if (!c) return;
    checkpoint();
    const p = playerById(c.playerId);
    if (!state.passed.includes(c.playerId)) state.passed.push(c.playerId);
    addLog(`<b>${esc(p.name)}</b> went unsold`);
    state.current = null;
    state.nominator++;
    commit();
  }

  function undo() {
    if (!undoStack.length) return toast("Nothing to undo.", true);
    state = JSON.parse(undoStack.pop());
    commit();
    toast("Undone.");
  }

  function releasePlayer(playerId) {
    const s = state.sales.find((x) => x.playerId === playerId);
    if (!s) return;
    const p = playerById(playerId), m = managerById(s.managerId);
    if (!confirm(`Return ${p.name} to the pool and refund ${fmt(s.price)} to ${m.name}?`)) return;
    checkpoint();
    state.sales = state.sales.filter((x) => x.playerId !== playerId);
    addLog(`↩ <b>${esc(p.name)}</b> released by ${esc(m.name)} (refund ${fmt(s.price)})`);
    commit();
  }

  // ---------- Rendering ----------
  function render() {
    renderRules();
    renderBanner();
    renderBlock();
    renderNominations();
    renderManagerStrip();
    renderLog();
    renderTeams();
    renderPlayers();
    renderSetup();
  }

  function renderRules() {
    const S = state.settings;
    $("#rules-bar").innerHTML = `
      <span>💰 Budget <b>${fmt(S.budget)}</b></span>
      <span>🏷 Start price <b>${fmt(S.startPrice)}</b></span>
      <span>⬆ Increment <b>${fmt(S.increment)}</b></span>
      <span>👥 Min squad <b>${S.minSquad}</b></span>
      ${S.maxSquad ? `<span>🚫 Max squad <b>${S.maxSquad}</b></span>` : ""}
      <span>🧑‍💼 Managers <b>${state.managers.length}</b></span>
      <span>✅ Sold <b>${state.sales.length}</b> / ${state.players.length}</span>`;
  }

  function renderBanner() {
    const b = $("#banner");
    b.classList.remove("warn");
    if (state.managers.length < 2) {
      b.innerHTML = `👋 Welcome! Go to <a href="#" data-goto="setup" style="color:inherit">Setup</a> and add the managers who are bidding (at least two).`;
      b.classList.add("warn");
      b.classList.remove("hidden");
    } else if (auctionComplete()) {
      b.innerHTML = `🏆 Every manager has at least ${state.settings.minSquad} players — the dream teams are complete! Keep bidding if you want deeper squads.`;
      b.classList.remove("hidden");
    } else {
      b.classList.add("hidden");
    }
  }

  function posChip(pos) { return `<span class="pos ${groupOf(pos)}">${esc(pos)}</span>`; }

  function renderBlock() {
    const el = $("#block");
    const c = state.current;
    if (!c) {
      const nom = currentNominator();
      el.innerHTML = `<div class="empty-block"><div>
        <div style="font-size:3rem">🏟️</div>
        <h2>No player on the block</h2>
        <p>${nom ? `<b style="color:${nom.color}">${esc(nom.name)}</b>, pick a player to nominate →` : "Pick a player to nominate →"}</p>
      </div></div>`;
      return;
    }
    const p = playerById(c.playerId);
    const leader = c.leader ? managerById(c.leader) : null;
    const next = nextBidAmount();
    const bidders = state.managers.map((m) => {
      const st = managerStats(m);
      const chk = canBid(m, next);
      return `<button class="bidder ${c.leader === m.id ? "leading" : ""}" data-bid="${m.id}" ${chk.ok ? "" : "disabled"} title="${esc(chk.ok ? "Bid " + fmt(next) : chk.why)}">
        <span class="bname"><span class="dot" style="background:${m.color}"></span>${esc(m.name)}</span>
        <span class="bsub">Left ${fmt(st.remaining)} · max bid ${fmt(Math.max(0, st.maxBid))} · ${st.count}/${state.settings.minSquad}</span>
        <span class="bcta">${c.leader === m.id ? "★ Leading" : chk.ok ? "Bid " + fmt(next) : esc(chk.why)}</span>
      </button>`;
    }).join("");
    el.innerHTML = `
      <div class="card">
        <div class="big-ovr">${esc(p.ovr)}</div>
        <div>
          <div class="name">${esc(p.name)}</div>
          <div class="meta">${posChip(p.pos)} &nbsp;${esc(p.club)} · ${esc(p.nation)}</div>
        </div>
      </div>
      <div class="bid-display">
        <div class="label">${c.bid == null ? "Opening price" : "Current bid"}</div>
        <div class="amount">${fmt(c.bid ?? state.settings.startPrice)}</div>
        <div class="leader">${leader ? `<span style="color:${leader.color}">${esc(leader.name)}</span> leads` : '<span class="muted">No bids yet</span>'}</div>
      </div>
      <div class="bidders">${bidders}</div>
      <div class="block-actions">
        <form class="custom-bid" id="custom-bid">
          <select id="cb-manager">${state.managers.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select>
          <input id="cb-amount" type="number" step="${state.settings.increment}" min="${next}" value="${next}" />
          <button class="btn ghost">Jump bid</button>
        </form>
        <div class="row gap">
          <button class="btn danger" id="btn-pass">Pass</button>
          <button class="btn gold big" id="btn-sell" ${leader ? "" : "disabled"}>🔨 Sold${leader ? " to " + esc(leader.name) : ""}</button>
        </div>
      </div>`;
  }

  function fillPosSelect(sel, keep) {
    const val = keep ?? sel.value;
    const positions = [...new Set(state.players.map((p) => p.pos))].sort((a, b) => POS_ORDER.indexOf(a) - POS_ORDER.indexOf(b));
    sel.innerHTML = `<option value="">All positions</option>` +
      GROUP_ORDER.map((g) => `<option value="@${g}">${GROUP_NAME[g]}</option>`).join("") +
      positions.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    sel.value = val || "";
  }
  function matchesPos(p, f) { return !f || (f.startsWith("@") ? groupOf(p.pos) === f.slice(1) : p.pos === f); }
  function matchesQuery(p, q) {
    if (!q) return true;
    q = q.toLowerCase();
    return [p.name, p.club, p.nation, p.pos].some((x) => String(x).toLowerCase().includes(q));
  }

  function renderNominations() {
    fillPosSelect($("#nom-pos"));
    const q = $("#nom-search").value.trim(), f = $("#nom-pos").value;
    const list = availablePlayers().filter((p) => matchesPos(p, f) && matchesQuery(p, q)).sort((a, b) => b.ovr - a.ovr);
    const nom = currentNominator();
    $("#nominator").innerHTML = nom ? `Next to nominate: <b style="color:${nom.color}">${esc(nom.name)}</b>` : "";
    $("#nom-list").innerHTML = list.length ? list.slice(0, 200).map((p) => `
      <div class="nom-item">
        ${posChip(p.pos)}<span class="ovr">${esc(p.ovr)}</span>
        <div class="who"><b>${esc(p.name)}</b><span>${esc(p.club)} · ${esc(p.nation)}${state.passed.includes(p.id) ? " · passed" : ""}</span></div>
        <button class="btn small" data-nominate="${p.id}" ${state.current ? "disabled" : ""}>Nominate</button>
      </div>`).join("") : `<p class="muted">No available players match.</p>`;
  }

  function renderManagerStrip() {
    const S = state.settings;
    $("#manager-strip").innerHTML = state.managers.length ? state.managers.map((m) => {
      const st = managerStats(m);
      const pct = Math.min(100, (st.count / S.minSquad) * 100);
      return `<div class="mcard" style="--c:${m.color}">
        <div class="mname">${esc(m.name)}</div>
        <div class="stats"><span>💰 ${fmt(st.remaining)} left</span><span>👥 ${st.count}/${S.minSquad}</span></div>
        <div class="stats muted"><span>Max bid ${fmt(Math.max(0, st.maxBid))}</span><span>${st.needs ? `needs ${st.needs}` : "✅ complete"}</span></div>
        <div class="progress"><div style="width:${pct}%"></div></div>
      </div>`;
    }).join("") : `<p class="muted">No managers yet.</p>`;
  }

  function renderLog() {
    $("#log").innerHTML = state.log.map((l) => `<li>${l}</li>`).join("") || `<li>Nothing yet.</li>`;
  }

  function renderTeams() {
    const S = state.settings;
    $("#teams").innerHTML = state.managers.length ? state.managers.map((m) => {
      const st = managerStats(m);
      const avg = st.count ? (st.sales.reduce((a, s) => a + Number(playerById(s.playerId)?.ovr || 0), 0) / st.count).toFixed(1) : "–";
      const groups = GROUP_ORDER.map((g) => {
        const rows = st.sales.map((s) => ({ s, p: playerById(s.playerId) })).filter(({ p }) => p && groupOf(p.pos) === g)
          .sort((a, b) => POS_ORDER.indexOf(a.p.pos) - POS_ORDER.indexOf(b.p.pos) || b.p.ovr - a.p.ovr);
        if (!rows.length) return "";
        return `<div class="group-title">${GROUP_NAME[g]} (${rows.length})</div>` + rows.map(({ s, p }) => `
          <div class="squad-row">${posChip(p.pos)}<span>${esc(p.name)} <span class="muted small">${esc(p.club)}</span></span>
          <span class="ovr">${esc(p.ovr)}</span>
          <span class="price">${fmt(s.price)} <button class="btn ghost small" title="Release player (refund)" data-release="${p.id}" style="padding:0 .3rem">×</button></span></div>`).join("");
      }).join("");
      return `<div class="team">
        <div class="team-head" style="--c:${m.color}">
          <h3>${esc(m.name)} <span class="badge ${st.needs ? "need" : "ok"}">${st.needs ? `needs ${st.needs} more` : "squad complete"}</span></h3>
          <div class="team-stats">
            <div><b>${st.count}</b><span>players</span></div>
            <div><b>${fmt(st.spent)}</b><span>spent</span></div>
            <div><b>${fmt(st.remaining)}</b><span>left</span></div>
            <div><b>${avg}</b><span>avg ovr</span></div>
          </div>
        </div>
        <div class="team-body">${groups || `<p class="muted">No players yet. Minimum squad: ${S.minSquad}.</p>`}</div>
      </div>`;
    }).join("") : `<p class="muted">Add managers in Setup to see squads.</p>`;
  }

  let sortKey = "ovr", sortDir = -1;
  function renderPlayers() {
    fillPosSelect($("#pl-pos"));
    const q = $("#pl-search").value.trim(), f = $("#pl-pos").value, status = $("#pl-status").value;
    const sold = soldMap();
    const statusOf = (p) => sold.has(p.id) ? "sold" : state.current?.playerId === p.id ? "block" : state.passed.includes(p.id) ? "unsold" : "available";
    const list = state.players.filter((p) => matchesPos(p, f) && matchesQuery(p, q) && (status === "all" || statusOf(p) === status || (status === "available" && statusOf(p) === "unsold")))
      .sort((a, b) => {
        let x = a[sortKey], y = b[sortKey];
        if (sortKey === "pos") { x = POS_ORDER.indexOf(x); y = POS_ORDER.indexOf(y); }
        return (x > y ? 1 : x < y ? -1 : 0) * sortDir;
      });
    const th = (k, label) => `<th data-sort="${k}">${label}${sortKey === k ? (sortDir > 0 ? " ▲" : " ▼") : ""}</th>`;
    $("#pl-table").innerHTML = `<thead><tr>${th("ovr", "OVR")}${th("pos", "Pos")}${th("name", "Name")}${th("club", "Club")}${th("nation", "Nation")}<th>Status</th><th></th></tr></thead><tbody>` +
      list.map((p) => {
        const s = sold.get(p.id), st = statusOf(p);
        const m = s && managerById(s.managerId);
        const label = st === "sold" ? `<span style="color:${m?.color}">● ${esc(m?.name)}</span> · ${fmt(s.price)}` : st === "block" ? "🔨 On the block" : st === "unsold" ? "Passed" : "Available";
        return `<tr class="${st === "sold" ? "sold" : ""}"><td class="ovr">${esc(p.ovr)}</td><td>${posChip(p.pos)}</td><td>${esc(p.name)}</td><td>${esc(p.club)}</td><td>${esc(p.nation)}</td>
          <td class="status">${label}</td>
          <td>${st === "available" || st === "unsold" ? `<button class="btn small" data-nominate="${p.id}" ${state.current ? "disabled" : ""}>Nominate</button>` : ""}</td></tr>`;
      }).join("") + `</tbody>`;
  }

  function renderSetup() {
    $("#manager-list").innerHTML = state.managers.map((m) => `
      <li><span class="dot" style="background:${m.color}"></span><span class="n">${esc(m.name)}</span>
      <button class="btn ghost small" data-rename="${m.id}">Rename</button>
      <button class="btn danger small" data-remove="${m.id}">Remove</button></li>`).join("");
    const form = $("#rules-form");
    if (!form.contains(document.activeElement)) {
      for (const k of Object.keys(DEFAULT_SETTINGS)) form.elements[k].value = state.settings[k];
    }
  }

  // ---------- UI helpers ----------
  let toastTimer;
  function toast(msg, isError = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("error", isError);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  function showView(name) {
    $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  }

  function openDialog(title, bodyHtml) {
    return new Promise((resolve) => {
      const d = $("#dialog");
      $("#dialog-title").textContent = title;
      $("#dialog-body").innerHTML = bodyHtml;
      d.returnValue = "";
      d.showModal();
      d.addEventListener("close", () => resolve(d.returnValue === "ok" ? new FormData($("#dialog-form")) : null), { once: true });
    });
  }

  function download(filename, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function parseCSV(text) {
    const rows = [];
    let row = [], field = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') q = false;
        else field += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(field); field = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += ch;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim()));
  }
  const csvCell = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);

  // ---------- Events ----------
  document.addEventListener("click", async (e) => {
    const t = e.target.closest("button, a");
    if (!t) return;
    if (t.classList.contains("tab")) return showView(t.dataset.view);
    if (t.dataset.goto) { e.preventDefault(); return showView(t.dataset.goto); }
    if (t.dataset.nominate) return nominate(t.dataset.nominate);
    if (t.dataset.bid) return placeBid(t.dataset.bid, nextBidAmount());
    if (t.dataset.release) return releasePlayer(t.dataset.release);
    if (t.dataset.remove) {
      const m = managerById(t.dataset.remove);
      if (state.sales.some((s) => s.managerId === m.id)) return toast("This manager owns players. Release them first or reset the auction.", true);
      if (state.current?.leader === m.id) return toast("This manager is leading the current lot.", true);
      checkpoint();
      state.managers = state.managers.filter((x) => x.id !== m.id);
      return commit();
    }
    if (t.dataset.rename) {
      const m = managerById(t.dataset.rename);
      const fd = await openDialog("Rename manager", `<label>Name<input name="name" maxlength="24" value="${esc(m.name)}" required></label>`);
      const name = fd?.get("name")?.trim();
      if (name) { checkpoint(); m.name = name; commit(); }
      return;
    }
    switch (t.id) {
      case "btn-sell": return sell();
      case "btn-pass": return passLot();
      case "btn-undo": return undo();
      case "btn-random": {
        if (state.current) return toast("Finish the current lot first.", true);
        const pool = availablePlayers().filter((p) => !state.passed.includes(p.id));
        const from = pool.length ? pool : availablePlayers();
        if (!from.length) return toast("No players left!", true);
        return nominate(from[Math.floor(Math.random() * from.length)].id);
      }
      case "btn-add-player": {
        const fd = await openDialog("Add player", `
          <label>Name<input name="name" required></label>
          <label>Position<select name="pos">${POS_ORDER.map((p) => `<option>${p}</option>`).join("")}</select></label>
          <label>Club<input name="club"></label>
          <label>Nation<input name="nation"></label>
          <label>Overall<input name="ovr" type="number" min="1" max="99" value="80"></label>`);
        if (!fd || !fd.get("name").trim()) return;
        checkpoint();
        state.players.push({ id: "c" + uid(), name: fd.get("name").trim(), pos: fd.get("pos"), club: fd.get("club").trim(), nation: fd.get("nation").trim(), ovr: Number(fd.get("ovr")) || 0 });
        commit();
        return toast("Player added.");
      }
      case "btn-export":
        return download(`dream-team-auction-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(state, null, 2), "application/json");
      case "btn-export-teams": {
        const lines = [["manager", "player", "position", "club", "nation", "overall", "price"].join(",")];
        for (const m of state.managers) for (const s of managerStats(m).sales) {
          const p = playerById(s.playerId);
          lines.push([m.name, p.name, p.pos, p.club, p.nation, p.ovr, s.price].map(csvCell).join(","));
        }
        return download("dream-team-squads.csv", lines.join("\n"), "text/csv");
      }
      case "btn-reset-auction":
        if (!confirm("Clear all bids and sales but keep managers, rules and the player pool?")) return;
        checkpoint();
        Object.assign(state, { sales: [], passed: [], current: null, nominator: 0, log: [] });
        return commit();
      case "btn-reset-all":
        if (!confirm("Delete EVERYTHING (managers, rules, sales, imported players)?")) return;
        checkpoint();
        state = freshState();
        return commit();
    }
  });

  $("#add-manager").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("#manager-name").value.trim();
    if (!name) return;
    if (state.managers.some((m) => m.name.toLowerCase() === name.toLowerCase())) return toast("That name is taken.", true);
    checkpoint();
    const used = new Set(state.managers.map((m) => m.color));
    const color = COLORS.find((c) => !used.has(c)) || COLORS[state.managers.length % COLORS.length];
    state.managers.push({ id: "m" + uid(), name, color });
    $("#manager-name").value = "";
    commit();
  });

  $("#rules-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const next = {
      budget: Number(f.budget.value), startPrice: Number(f.startPrice.value), increment: Number(f.increment.value),
      minSquad: Math.round(Number(f.minSquad.value)), maxSquad: Math.max(0, Math.round(Number(f.maxSquad.value) || 0)),
    };
    if (!(next.budget > 0 && next.startPrice > 0 && next.increment > 0 && next.minSquad > 0)) return toast("All values must be positive.", true);
    if (next.startPrice * next.minSquad > next.budget) return toast("Budget can't cover the minimum squad at the starting price.", true);
    if (next.maxSquad && next.maxSquad < next.minSquad) return toast("Max squad must be ≥ min squad.", true);
    if (state.sales.length && !confirm("Players have already been sold. Change rules anyway?")) return;
    checkpoint();
    state.settings = next;
    commit();
    toast("Rules saved.");
  });

  document.addEventListener("submit", (e) => {
    if (e.target.id !== "custom-bid") return;
    e.preventDefault();
    placeBid($("#cb-manager").value, $("#cb-amount").value);
  });

  ["#nom-search", "#nom-pos"].forEach((s) => $(s).addEventListener("input", renderNominations));
  ["#pl-search", "#pl-pos", "#pl-status"].forEach((s) => $(s).addEventListener("input", renderPlayers));
  $("#pl-table").addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (!th) return;
    const k = th.dataset.sort;
    sortDir = sortKey === k ? -sortDir : (k === "ovr" ? -1 : 1);
    sortKey = k;
    renderPlayers();
  });

  $("#csv-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const rows = parseCSV(await file.text());
    if (rows.length < 2) return toast("CSV looks empty.", true);
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const col = (...names) => head.findIndex((h) => names.includes(h));
    const ci = { name: col("name", "player", "player name"), pos: col("position", "pos"), club: col("club", "team"), nation: col("nation", "nationality", "country"), ovr: col("overall", "ovr", "rating") };
    if (ci.name < 0 || ci.pos < 0) return toast("CSV needs at least 'name' and 'position' columns.", true);
    const players = rows.slice(1).map((r, i) => ({
      id: "i" + i, name: (r[ci.name] || "").trim(), pos: (r[ci.pos] || "").trim().toUpperCase().split(/[\s/|]+/)[0],
      club: ci.club >= 0 ? (r[ci.club] || "").trim() : "", nation: ci.nation >= 0 ? (r[ci.nation] || "").trim() : "",
      ovr: ci.ovr >= 0 ? Number(r[ci.ovr]) || 0 : 0,
    })).filter((p) => p.name);
    if (!confirm(`Replace the player pool with ${players.length} players from ${file.name}? This resets all sales.`)) return;
    checkpoint();
    Object.assign(state, { players, sales: [], passed: [], current: null, nominator: 0, log: [] });
    commit();
    toast(`Imported ${players.length} players.`);
  });

  $("#backup-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const s = JSON.parse(await file.text());
      if (!Array.isArray(s.players) || !Array.isArray(s.managers)) throw new Error("bad file");
      checkpoint();
      state = { ...freshState(), ...s, settings: { ...DEFAULT_SETTINGS, ...s.settings } };
      commit();
      toast("Backup restored.");
    } catch { toast("That isn't a valid backup file.", true); }
  });

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); }
  });

  render();
})();
