/* Dream Team Auction
 *
 * Three modes:
 *  - "host":  this browser owns the auction state (saved in localStorage) and opens a party with a
 *             short code. Other people join over WebRTC (PeerJS) and send bids; the host validates every
 *             action and broadcasts the new state to everyone.
 *  - "guest": joined a party with a name + code. Renders the host's state and can only bid as
 *             themselves (and nominate when it is their turn).
 *  - "local": the original single-screen mode, no networking.
 */
(() => {
  "use strict";

  const STORAGE_KEY = "dreamTeamAuction.v1";
  const SESSION_KEY = "dreamTeamSession.v1";
  const PEER_PREFIX = "fifa-dream-team-27-";
  const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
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
  const cleanName = (n) => String(n || "").replace(/\s+/g, " ").trim().slice(0, 24);
  const cleanCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

  function buildDefaultPlayers() {
    // Rows are [eaId, name, pos, club, nation, ovr]; older lists had no eaId.
    return (window.DEFAULT_PLAYERS || []).map((r, i) => {
      const [eaId, name, pos, club, nation, ovr] = typeof r[0] === "number" ? r : [null, ...r];
      return { id: eaId != null ? "ea" + eaId : "p" + i, name, pos, club, nation, ovr };
    });
  }
  function freshState() {
    return {
      settings: { ...DEFAULT_SETTINGS },
      managers: [],     // {id, name, color, clientId?}
      players: buildDefaultPlayers(),
      playersRev: 1,
      sales: [],        // {playerId, managerId, price}
      passed: [],       // playerIds that went unsold
      current: null,    // {playerId, bid, leader, history:[{managerId, amount}]}
      nominator: 0,
      log: [],
    };
  }

  // ---------- Mode & state ----------
  let mode = null;          // "host" | "guest" | "local"
  let myId = null;          // my manager id (host/guest)
  let state = freshState(); // guests receive this from the host
  let undoStack = [];
  let onlineIds = new Set();
  const isAdmin = () => mode === "host" || mode === "local";

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        return { ...freshState(), ...s, settings: { ...DEFAULT_SETTINGS, ...s.settings } };
      }
    } catch (e) { console.warn("Could not load saved state", e); }
    return freshState();
  }
  function save() { if (isAdmin()) localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  function checkpoint() {
    undoStack.push(JSON.stringify(state));
    if (undoStack.length > 100) undoStack.shift();
  }
  function commit() { save(); render(); if (mode === "host") Net.broadcastState(); }

  const loadSession = () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; } catch { return null; } };
  const saveSession = (s) => s ? localStorage.setItem(SESSION_KEY, JSON.stringify(s)) : localStorage.removeItem(SESSION_KEY);
  function clientId() {
    let id = localStorage.getItem("dreamTeamClientId");
    if (!id) { id = uid() + uid(); localStorage.setItem("dreamTeamClientId", id); }
    return id;
  }

  // ---------- Derived data ----------
  const playerById = (id) => state.players.find((p) => p.id === id);
  const managerById = (id) => state.managers.find((m) => m.id === id);
  const managerByName = (n) => state.managers.find((m) => m.name.toLowerCase() === n.toLowerCase());
  const soldMap = () => new Map(state.sales.map((s) => [s.playerId, s]));

  function managerStats(m) {
    const S = state.settings;
    const sales = state.sales.filter((s) => s.managerId === m.id);
    const spent = sales.reduce((a, s) => a + s.price, 0);
    const count = sales.length;
    const remaining = S.budget - spent;
    // Keep enough money to fill every remaining required slot at the starting price.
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
    return list.length ? list[state.nominator % list.length] : null;
  }
  function auctionComplete() {
    return state.managers.length >= 2 && state.managers.every((m) => managerStats(m).count >= state.settings.minSquad);
  }
  const mayNominate = () => isAdmin() || (mode === "guest" && currentNominator()?.id === myId);
  function addLog(html) { state.log.unshift(html); state.log = state.log.slice(0, 300); }

  // ---------- Authoritative actions (run on host / local) ----------
  // Each returns an error string, or nothing on success. `actor` is the manager id that asked
  // (null = the auctioneer acting from the host screen, who may do anything).
  const Actions = {
    nominate({ playerId }, actor) {
      if (state.managers.length < 2) return "Need at least two managers before the auction can start.";
      if (state.current) return "Finish the current lot first (sell or pass).";
      if (actor && currentNominator()?.id !== actor) return `It's ${currentNominator()?.name || "someone else"}'s turn to nominate.`;
      const p = playerById(playerId);
      if (!p || soldMap().has(playerId)) return "That player isn't available.";
      checkpoint();
      state.current = { playerId, bid: null, leader: null, history: [] };
      state.passed = state.passed.filter((id) => id !== playerId);
      const nom = actor ? managerById(actor) : currentNominator();
      addLog(`<b>${esc(p.name)}</b> nominated${nom ? ` by ${esc(nom.name)}` : ""}`);
      commit();
    },
    randomNominate(_, actor) {
      const pool = availablePlayers().filter((p) => !state.passed.includes(p.id));
      const from = pool.length ? pool : availablePlayers();
      if (!from.length) return "No players left!";
      return Actions.nominate({ playerId: from[Math.floor(Math.random() * from.length)].id }, actor);
    },
    bid({ managerId, amount }, actor) {
      if (actor && managerId !== actor) return "You can only bid for yourself.";
      const m = managerById(managerId);
      const c = state.current;
      if (!c) return "No player on the block.";
      if (!m) return "Unknown manager.";
      amount = Number(amount);
      const min = nextBidAmount();
      if (!Number.isFinite(amount) || !validAmount(amount)) return `Bids go up in steps of ${fmt(state.settings.increment)}.`;
      if (amount < min - 1e-9) return c.bid == null ? `Bid must be at least ${fmt(min)}.` : `Too late! The bid is already ${fmt(c.bid)}, so the next bid is ${fmt(min)}.`;
      const chk = canBid(m, amount);
      if (!chk.ok) return `${m.name}: ${chk.why}`;
      checkpoint();
      c.bid = amount;
      c.leader = m.id;
      c.history.push({ managerId: m.id, amount });
      commit();
    },
    sell() {
      const c = state.current;
      if (!c || c.leader == null) return "No bids yet. Pass the player instead.";
      checkpoint();
      const p = playerById(c.playerId), m = managerById(c.leader);
      state.sales.push({ playerId: c.playerId, managerId: c.leader, price: c.bid });
      addLog(`🔨 <b>${esc(p.name)}</b> sold to <b>${esc(m.name)}</b> for <b>${fmt(c.bid)}</b>`);
      state.current = null;
      state.nominator++;
      commit();
      announce(`🔨 ${p.name} → ${m.name} for ${fmt(c.bid)}`);
    },
    pass() {
      const c = state.current;
      if (!c) return;
      checkpoint();
      const p = playerById(c.playerId);
      if (!state.passed.includes(c.playerId)) state.passed.push(c.playerId);
      addLog(`<b>${esc(p.name)}</b> went unsold`);
      state.current = null;
      state.nominator++;
      commit();
      announce(`${p.name} went unsold`);
    },
  };

  function act(type, payload = {}) {
    if (mode === "guest") return Net.send({ type: "action", action: type, payload });
    const err = Actions[type](payload, null);
    if (err) toast(err, true);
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

  // Bring the auction's player pool up to date with the bundled players.js (e.g. after EA's
  // fortnightly ratings update) without losing any sales or bids.
  function applyLatestRatings() {
    const latest = buildDefaultPlayers();
    const byId = new Map(state.players.map((p) => [p.id, p]));
    const byName = new Map(state.players.map((p) => [p.name.toLowerCase(), p]));
    let changed = 0, added = 0;
    for (const n of latest) {
      const cur = byId.get(n.id) || byName.get(n.name.toLowerCase());
      if (!cur) { added++; continue; }
      if (cur.ovr !== n.ovr || cur.club !== n.club || cur.pos !== n.pos || cur.nation !== n.nation) changed++;
    }
    if (!changed && !added) return toast(`Already up to date (ratings from ${window.PLAYERS_UPDATED || "the bundled list"}).`);
    if (!confirm(`Apply the latest ratings${window.PLAYERS_UPDATED ? ` (${window.PLAYERS_UPDATED})` : ""}? ${changed} players change and ${added} are new. Sales and bids are kept.`)) return;
    checkpoint();
    for (const n of latest) {
      const cur = byId.get(n.id) || byName.get(n.name.toLowerCase());
      if (cur) Object.assign(cur, { name: n.name, pos: n.pos, club: n.club, nation: n.nation, ovr: n.ovr });
      else state.players.push(n);
    }
    state.playersRev = (state.playersRev || 0) + 1;
    addLog(`↻ Ratings updated: ${changed} changed, ${added} new players`);
    commit();
    toast("Latest ratings applied.");
  }

  function addManager(name, extra = {}) {
    const used = new Set(state.managers.map((m) => m.color));
    const color = COLORS.find((c) => !used.has(c)) || COLORS[state.managers.length % COLORS.length];
    const m = { id: "m" + uid(), name, color, ...extra };
    state.managers.push(m);
    return m;
  }

  // ---------- Networking (PeerJS / WebRTC) ----------
  const Net = (() => {
    let peer = null;
    let hostConn = null;          // guest -> host connection
    const conns = new Map();      // host: peerId -> {conn, managerId}
    let code = null, myName = null, retryTimer = null, closing = false, joined = false;

    // Optional self-hosted PeerJS server: ?peerHost=example.com&peerPort=443&peerPath=/&peerSecure=1
    function peerOptions() {
      const q = new URLSearchParams(location.search);
      const o = { debug: 1 };
      if (q.get("peerHost")) {
        o.host = q.get("peerHost");
        o.port = Number(q.get("peerPort") || 443);
        o.path = q.get("peerPath") || "/";
        o.secure = q.get("peerSecure") ? q.get("peerSecure") === "1" : o.port === 443;
      }
      return o;
    }
    function newCode() { let c = ""; for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return c; }
    function destroy() {
      closing = true;
      clearTimeout(retryTimer);
      try { peer?.destroy(); } catch {}
      peer = null; hostConn = null; conns.clear(); joined = false;
      setTimeout(() => { closing = false; }, 0);
    }

    // ----- Host -----
    function host(name, existingCode, attempt = 0) {
      myName = name;
      code = existingCode || newCode();
      setLobbyStatus(attempt ? `Reopening party ${code}… (attempt ${attempt + 1})` : "Opening party…");
      peer = new Peer(PEER_PREFIX + code, peerOptions());
      peer.on("open", () => {
        mode = "host";
        state = loadSaved();
        let me = managerByName(name);
        if (!me) { checkpoint(); me = addManager(name); }
        myId = me.id;
        me.clientId = clientId();
        saveSession({ role: "host", code, name });
        refreshOnline();
        enterApp();
        commit();
        setConn("");
      });
      peer.on("connection", (conn) => {
        conn.on("data", (msg) => onHostMessage(conn, msg));
        conn.on("close", () => {
          if (conns.get(conn.peer)?.conn !== conn) return; // an older connection from a peer that already reconnected
          conns.delete(conn.peer); refreshOnline(); broadcastState(); render();
        });
        conn.on("error", () => {});
      });
      peer.on("disconnected", () => { if (!closing && peer && !peer.destroyed) { setConn("Lost the connection to the matchmaking server. Reconnecting…"); setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000); } });
      peer.on("error", (err) => {
        if (err.type === "unavailable-id") {
          // Our own previous tab may still hold the id for a few seconds after a reload.
          try { peer.destroy(); } catch {}
          if (existingCode && attempt < 8) return void (retryTimer = setTimeout(() => host(name, existingCode, attempt + 1), 2500));
          if (!existingCode) return host(name, null, 0);
          setLobbyStatus(`Party code ${code} is in use somewhere else. Create a new party instead.`, true);
          saveSession(null); showLobby();
          return;
        }
        if (err.type === "peer-unavailable") return;
        console.warn("Peer error", err);
        if (mode === "host") setConn(`Connection problem: ${err.type}. Retrying…`, true);
        else setLobbyStatus(`Could not open the party (${err.type}). Check your internet connection and try again.`, true);
      });
    }

    function onHostMessage(conn, msg) {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "join") {
        const name = cleanName(msg.name);
        if (!name) return conn.send({ type: "rejected", reason: "Please enter a name." });
        let m = managerByName(name);
        if (m) {
          const takenOnline = m.id === myId || [...conns.values()].some((c) => c.managerId === m.id && c.conn.peer !== conn.peer && c.conn.open);
          if (takenOnline && m.clientId !== msg.clientId) return conn.send({ type: "rejected", reason: `"${m.name}" is already in this party. Pick a different name.` });
          if (m.id === myId) return conn.send({ type: "rejected", reason: `"${m.name}" is the host's name. Pick a different name.` });
          // Same person on another device/after a refresh: let them take their seat back.
          for (const [pid, c] of conns) if (c.managerId === m.id && pid !== conn.peer) { try { c.conn.close(); } catch {} conns.delete(pid); }
          m.clientId = msg.clientId;
        } else {
          if (state.settings.maxManagers && state.managers.length >= state.settings.maxManagers) return conn.send({ type: "rejected", reason: "The party is full." });
          checkpoint();
          m = addManager(name, { clientId: msg.clientId });
          addLog(`👋 <b>${esc(name)}</b> joined the party`);
        }
        conns.set(conn.peer, { conn, managerId: m.id });
        refreshOnline();
        conn.send({ type: "welcome", managerId: m.id, code, playersRev: state.playersRev });
        sendPlayers(conn);
        commit();
        toast(`${m.name} joined`);
        return;
      }
      const entry = conns.get(conn.peer);
      if (!entry) return;
      if (msg.type === "action" && ["nominate", "randomNominate", "bid"].includes(msg.action) && managerById(entry.managerId)) {
        const err = Actions[msg.action](msg.payload || {}, entry.managerId);
        if (err) conn.send({ type: "error", message: err });
      }
    }

    function publicState() {
      const { players, ...rest } = state;
      return { ...rest, managers: state.managers.map(({ clientId, ...m }) => m) };
    }
    function sendPlayers(conn) { conn.send({ type: "players", players: state.players, rev: state.playersRev }); }
    let lastRev = null;
    function broadcastState() {
      if (mode !== "host") return;
      const playersChanged = lastRev !== state.playersRev;
      lastRev = state.playersRev;
      const msg = { type: "state", state: publicState(), online: [...onlineIds] };
      for (const { conn } of conns.values()) {
        if (!conn.open) continue;
        if (playersChanged) sendPlayers(conn);
        conn.send(msg);
      }
    }
    function broadcast(msg) { for (const { conn } of conns.values()) if (conn.open) conn.send(msg); }
    function refreshOnline() {
      onlineIds = new Set([myId, ...[...conns.values()].filter((c) => c.conn.open).map((c) => c.managerId)].filter(Boolean));
    }
    function kick(managerId) {
      for (const [pid, c] of conns) if (c.managerId === managerId) { try { c.conn.send({ type: "kicked" }); setTimeout(() => c.conn.close(), 300); } catch {} conns.delete(pid); }
      refreshOnline();
    }

    // ----- Guest -----
    let players = null;
    function join(name, partyCode) {
      myName = name; code = partyCode;
      setLobbyStatus(`Looking for party ${partyCode}…`);
      peer = new Peer(peerOptions());
      peer.on("open", connect);
      peer.on("error", (err) => {
        if (err.type === "peer-unavailable") {
          if (!joined) { setLobbyStatus(`No party found with code ${code}. Check the code with your host.`, true); destroy(); showLobby(); }
          else scheduleReconnect();
          return;
        }
        console.warn("Peer error", err);
        if (!joined) { setLobbyStatus(`Could not connect (${err.type}). Check your internet connection and try again.`, true); destroy(); showLobby(); }
        else scheduleReconnect();
      });
      peer.on("disconnected", () => { if (!closing && peer && !peer.destroyed) setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000); });
    }
    function connect() {
      if (!peer || peer.destroyed) return;
      const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
      hostConn = conn;
      const openTimeout = setTimeout(() => { if (!conn.open) { try { conn.close(); } catch {} if (!joined) { setLobbyStatus("The host didn't answer. Check the code, or ask the host to keep their tab open.", true); destroy(); showLobby(); } else scheduleReconnect(); } }, 15000);
      conn.on("open", () => { clearTimeout(openTimeout); conn.send({ type: "join", name: myName, clientId: clientId() }); });
      conn.on("data", onGuestMessage);
      conn.on("close", () => { if (hostConn === conn && !closing && joined) { setConn("Lost connection to the host. Reconnecting…", true); scheduleReconnect(); } });
      conn.on("error", () => {});
    }
    function scheduleReconnect() {
      clearTimeout(retryTimer);
      setConn("Lost connection to the host. Reconnecting…", true);
      retryTimer = setTimeout(() => { if (peer && !peer.destroyed) connect(); }, 3000);
    }
    function onGuestMessage(msg) {
      if (!msg || typeof msg !== "object") return;
      switch (msg.type) {
        case "welcome":
          joined = true; myId = msg.managerId; mode = "guest";
          saveSession({ role: "guest", code, name: myName });
          setConn("");
          enterApp();
          break;
        case "players":
          players = msg.players;
          state.players = players;
          render();
          break;
        case "state":
          state = { ...msg.state, players: players || [] };
          onlineIds = new Set(msg.online || []);
          render();
          break;
        case "error": toast(msg.message, true); break;
        case "announce": toast(msg.message); break;
        case "rejected":
          setLobbyStatus(msg.reason, true);
          saveSession(null); destroy(); mode = null; showLobby();
          break;
        case "kicked":
          saveSession(null); destroy(); mode = null; showLobby();
          setLobbyStatus("The host removed you from the party.", true);
          break;
      }
    }
    function send(msg) {
      if (hostConn?.open) hostConn.send(msg);
      else toast("Not connected to the host right now. Reconnecting…", true);
    }

    return { host, join, destroy, broadcastState, broadcast, kick, send, refreshOnline, get code() { return code; } };
  })();

  function announce(message) {
    toast(message);
    if (mode === "host") Net.broadcast({ type: "announce", message });
  }

  // ---------- Lobby / mode switching ----------
  function showLobby() {
    $("#lobby").classList.remove("hidden");
    const q = new URLSearchParams(location.search).get("party");
    if (q && !$("#join-code").value) $("#join-code").value = cleanCode(q);
    const last = localStorage.getItem("dreamTeamLastName");
    if (last) { if (!$("#join-name").value) $("#join-name").value = last; if (!$("#host-name").value) $("#host-name").value = last; }
    setConn("");
  }
  function enterApp() {
    $("#lobby").classList.add("hidden");
    document.body.classList.toggle("guest", mode === "guest");
    setLobbyStatus("");
    render();
  }
  function setLobbyStatus(msg, isError = false) {
    const el = $("#lobby-status");
    el.textContent = msg;
    el.classList.toggle("error", isError);
  }
  function setConn(msg, isError = false) {
    const el = $("#conn-bar");
    el.textContent = msg;
    el.classList.toggle("hidden", !msg);
    el.classList.toggle("error", isError);
  }
  function inviteLink() {
    const u = new URL(location.href);
    u.search = "";
    const keep = new URLSearchParams(location.search);
    for (const k of ["peerHost", "peerPort", "peerPath", "peerSecure"]) if (keep.get(k)) u.searchParams.set(k, keep.get(k));
    u.searchParams.set("party", Net.code);
    u.hash = "";
    return u.toString();
  }
  function leaveParty() {
    const msg = mode === "host"
      ? "Close the party? Everyone will be disconnected. The auction stays saved on this device, so you can host it again later."
      : "Leave this party? You can rejoin with the same name and code.";
    if (mode !== "local" && !confirm(msg)) return;
    Net.destroy();
    saveSession(null);
    mode = null; myId = null; onlineIds = new Set();
    document.body.classList.remove("guest");
    state = freshState();
    $("#party-chip").classList.add("hidden");
    showLobby();
  }

  // ---------- Rendering ----------
  function render() {
    if (!mode) return;
    renderPartyChip();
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

  function renderPartyChip() {
    const chip = $("#party-chip");
    if (mode === "local") {
      chip.innerHTML = `<span class="muted">One-screen mode</span><button class="btn ghost small" data-leave>Exit</button>`;
    } else {
      const me = managerById(myId);
      chip.innerHTML = `<span>${me ? `<span class="dot" style="background:${me.color}"></span> ${esc(me.name)} · ` : ""}Party <span class="code">${esc(Net.code)}</span></span>
        <button class="btn ghost small" data-copy-invite title="Copy invite link">🔗 Invite</button>
        <button class="btn ghost small" data-leave>${mode === "host" ? "Close" : "Leave"}</button>`;
    }
    chip.classList.remove("hidden");
  }

  function renderRules() {
    const S = state.settings;
    $("#rules-bar").innerHTML = `
      <span>💰 Budget <b>${fmt(S.budget)}</b></span>
      <span>🏷 Start price <b>${fmt(S.startPrice)}</b></span>
      <span>⬆ Increment <b>${fmt(S.increment)}</b></span>
      <span>👥 Min squad <b>${S.minSquad}</b></span>
      ${S.maxSquad ? `<span>🚫 Max squad <b>${S.maxSquad}</b></span>` : ""}
      <span>🧑‍💼 Managers <b>${state.managers.length}</b>${mode !== "local" ? ` (${onlineIds.size} online)` : ""}</span>
      <span>✅ Sold <b>${state.sales.length}</b> / ${state.players.length}</span>`;
  }

  function renderBanner() {
    const b = $("#banner");
    b.classList.remove("warn");
    if (state.managers.length < 2) {
      b.innerHTML = mode === "local"
        ? `👋 Welcome! Go to <a href="#" data-goto="setup" style="color:inherit">Setup</a> and add the managers who are bidding (at least two).`
        : mode === "host"
          ? `👋 Share party code <b style="letter-spacing:.15em">${esc(Net.code)}</b> (or the 🔗 Invite link). Friends join with their name and the code. The auction can start once at least two people are in.`
          : `⏳ Waiting for more people to join party <b>${esc(Net.code)}</b>…`;
      b.classList.add("warn");
      b.classList.remove("hidden");
    } else if (auctionComplete()) {
      b.innerHTML = `🏆 Every manager has at least ${state.settings.minSquad} players. The dream teams are complete! You can keep bidding for deeper squads.`;
      b.classList.remove("hidden");
    } else {
      b.classList.add("hidden");
    }
  }

  const posChip = (pos) => `<span class="pos ${groupOf(pos)}">${esc(pos)}</span>`;
  const onlineDot = (m) => mode === "local" ? "" : `<span class="online ${onlineIds.has(m.id) ? "on" : ""}" title="${onlineIds.has(m.id) ? "Online" : "Offline"}"></span>`;

  function renderBlock() {
    const el = $("#block");
    const c = state.current;
    if (!c) {
      const nom = currentNominator();
      const mine = nom && nom.id === myId;
      el.innerHTML = `<div class="empty-block"><div>
        <div style="font-size:3rem">🏟️</div>
        <h2>${mine ? "Your turn to nominate!" : "No player on the block"}</h2>
        <p>${nom ? (mine ? "Pick a player from the list →" : `Waiting for <b style="color:${nom.color}">${esc(nom.name)}</b> to nominate a player${isAdmin() ? " (or nominate for them →)" : "…"}`) : "Pick a player to nominate →"}</p>
      </div></div>`;
      return;
    }
    const p = playerById(c.playerId) || { name: "…", pos: "", club: "", nation: "", ovr: "" };
    const leader = c.leader ? managerById(c.leader) : null;
    const next = nextBidAmount();
    const me = managerById(myId);
    const myChk = me ? canBid(me, next) : null;
    const myBidBox = mode === "guest" && me ? `
      <div class="my-bid">
        <button class="btn big" data-bid="${me.id}" data-amount="${next}" ${myChk.ok ? "" : "disabled"}>${c.leader === me.id ? "★ You're leading" : myChk.ok ? `Bid ${fmt(next)}` : esc(myChk.why)}</button>
      </div>` : "";
    const bidders = state.managers.map((m) => {
      const st = managerStats(m);
      const chk = canBid(m, next);
      const clickable = chk.ok && (isAdmin() || m.id === myId);
      return `<button class="bidder ${c.leader === m.id ? "leading" : ""} ${m.id === myId ? "mine" : ""}" data-bid="${m.id}" data-amount="${next}" ${clickable ? "" : "disabled"} title="${esc(chk.ok ? "Bid " + fmt(next) : chk.why)}">
        <span class="bname"><span class="dot" style="background:${m.color}"></span>${esc(m.name)}</span>
        <span class="bsub">Left ${fmt(st.remaining)} · max bid ${fmt(Math.max(0, st.maxBid))} · ${st.count}/${state.settings.minSquad}</span>
        <span class="bcta ${!clickable && c.leader !== m.id ? "muted" : ""}">${c.leader === m.id ? "★ Leading" : chk.ok ? (clickable ? "Bid " + fmt(next) : "Can bid") : esc(chk.why)}</span>
      </button>`;
    }).join("");
    const managerSelect = isAdmin()
      ? `<select id="cb-manager">${state.managers.map((m) => `<option value="${m.id}" ${m.id === myId ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>`
      : `<input type="hidden" id="cb-manager" value="${esc(myId)}">`;
    const prevJump = $("#cb-amount");
    const keepJump = prevJump && document.activeElement === prevJump && Number(prevJump.value) >= next ? prevJump.value : next;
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
        <div class="leader">${leader ? `<span style="color:${leader.color}">${esc(leader.id === myId ? "You" : leader.name)}</span> ${leader.id === myId ? "lead" : "leads"}` : '<span class="muted">No bids yet</span>'}</div>
      </div>
      ${myBidBox}
      <div class="bidders">${bidders}</div>
      <div class="block-actions">
        <form class="custom-bid" id="custom-bid">
          ${managerSelect}
          <input id="cb-amount" type="number" step="${state.settings.increment}" min="${next}" value="${keepJump}" />
          <button class="btn ghost">Jump bid</button>
        </form>
        ${isAdmin() ? `<div class="row gap">
          <button class="btn danger" id="btn-pass">Pass</button>
          <button class="btn gold big" id="btn-sell" ${leader ? "" : "disabled"}>🔨 Sold${leader ? " to " + esc(leader.name) : ""}</button>
        </div>` : `<span class="muted small">The host closes each lot.</span>`}
      </div>`;
    if (mode === "guest" && document.activeElement === prevJump) $("#cb-amount")?.focus();
  }

  function fillPosSelect(sel) {
    const val = sel.value;
    const positions = [...new Set(state.players.map((p) => p.pos))].sort((a, b) => POS_ORDER.indexOf(a) - POS_ORDER.indexOf(b));
    sel.innerHTML = `<option value="">All positions</option>` +
      GROUP_ORDER.map((g) => `<option value="@${g}">${GROUP_NAME[g]}</option>`).join("") +
      positions.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    sel.value = val || "";
  }
  const matchesPos = (p, f) => !f || (f.startsWith("@") ? groupOf(p.pos) === f.slice(1) : p.pos === f);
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
    const can = !state.current && mayNominate();
    $("#nominator").innerHTML = nom ? `Next to nominate: <b style="color:${nom.color}">${esc(nom.id === myId ? "You" : nom.name)}</b>` : "";
    $("#btn-random").disabled = !can;
    $("#nom-list").innerHTML = list.length ? list.slice(0, 200).map((p) => `
      <div class="nom-item">
        ${posChip(p.pos)}<span class="ovr">${esc(p.ovr)}</span>
        <div class="who"><b>${esc(p.name)}</b><span>${esc(p.club)} · ${esc(p.nation)}${state.passed.includes(p.id) ? " · passed" : ""}</span></div>
        <button class="btn small" data-nominate="${p.id}" ${can ? "" : "disabled"}>Nominate</button>
      </div>`).join("") : `<p class="muted">No available players match.</p>`;
  }

  function renderManagerStrip() {
    const S = state.settings;
    $("#manager-strip").innerHTML = state.managers.length ? state.managers.map((m) => {
      const st = managerStats(m);
      const pct = Math.min(100, (st.count / S.minSquad) * 100);
      return `<div class="mcard" style="--c:${m.color}">
        <div class="mname row gap">${onlineDot(m)}${esc(m.name)}${m.id === myId ? ' <span class="muted small">(you)</span>' : ""}</div>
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
          <span class="price">${fmt(s.price)}${isAdmin() ? ` <button class="btn ghost small" title="Release player (refund)" data-release="${p.id}" style="padding:0 .3rem">×</button>` : ""}</span></div>`).join("");
      }).join("");
      return `<div class="team">
        <div class="team-head" style="--c:${m.color}">
          <h3><span class="row gap">${onlineDot(m)}${esc(m.name)}</span> <span class="badge ${st.needs ? "need" : "ok"}">${st.needs ? `needs ${st.needs} more` : "squad complete"}</span></h3>
          <div class="team-stats">
            <div><b>${st.count}</b><span>players</span></div>
            <div><b>${fmt(st.spent)}</b><span>spent</span></div>
            <div><b>${fmt(st.remaining)}</b><span>left</span></div>
            <div><b>${avg}</b><span>avg ovr</span></div>
          </div>
        </div>
        <div class="team-body">${groups || `<p class="muted">No players yet. Minimum squad: ${S.minSquad}.</p>`}</div>
      </div>`;
    }).join("") : `<p class="muted">No managers yet.</p>`;
  }

  let sortKey = "ovr", sortDir = -1;
  const TABLE_LIMIT = 600;
  function renderPlayers() {
    $("#ratings-date").textContent = window.PLAYERS_UPDATED ? `Official EA ratings, downloaded ${window.PLAYERS_UPDATED}.` : "";
    fillPosSelect($("#pl-pos"));
    const q = $("#pl-search").value.trim(), f = $("#pl-pos").value, status = $("#pl-status").value;
    const sold = soldMap();
    const can = !state.current && mayNominate();
    const statusOf = (p) => sold.has(p.id) ? "sold" : state.current?.playerId === p.id ? "block" : state.passed.includes(p.id) ? "unsold" : "available";
    const list = state.players.filter((p) => matchesPos(p, f) && matchesQuery(p, q) && (status === "all" || statusOf(p) === status || (status === "available" && statusOf(p) === "unsold")))
      .sort((a, b) => {
        let x = a[sortKey], y = b[sortKey];
        if (sortKey === "pos") { x = POS_ORDER.indexOf(x); y = POS_ORDER.indexOf(y); }
        return (x > y ? 1 : x < y ? -1 : 0) * sortDir;
      });
    const th = (k, label) => `<th data-sort="${k}">${label}${sortKey === k ? (sortDir > 0 ? " ▲" : " ▼") : ""}</th>`;
    $("#pl-table").innerHTML = `<thead><tr>${th("ovr", "OVR")}${th("pos", "Pos")}${th("name", "Name")}${th("club", "Club")}${th("nation", "Nation")}<th>Status</th><th></th></tr></thead><tbody>` +
      list.slice(0, TABLE_LIMIT).map((p) => {
        const s = sold.get(p.id), st = statusOf(p);
        const m = s && managerById(s.managerId);
        const label = st === "sold" ? `<span style="color:${m?.color}">● ${esc(m?.name)}</span> · ${fmt(s.price)}` : st === "block" ? "🔨 On the block" : st === "unsold" ? "Passed" : "Available";
        return `<tr class="${st === "sold" ? "sold" : ""}"><td class="ovr">${esc(p.ovr)}</td><td>${posChip(p.pos)}</td><td>${esc(p.name)}</td><td>${esc(p.club)}</td><td>${esc(p.nation)}</td>
          <td class="status">${label}</td>
          <td>${(st === "available" || st === "unsold") ? `<button class="btn small" data-nominate="${p.id}" ${can ? "" : "disabled"}>Nominate</button>` : ""}</td></tr>`;
      }).join("") +
      (list.length > TABLE_LIMIT ? `<tr><td colspan="7" class="muted">Showing ${TABLE_LIMIT} of ${list.length}. Search to narrow it down.</td></tr>` : "") + `</tbody>`;
  }

  function renderSetup() {
    $("#manager-list").innerHTML = state.managers.map((m) => `
      <li>${onlineDot(m)}<span class="dot" style="background:${m.color}"></span><span class="n">${esc(m.name)}${m.id === myId ? ' <span class="muted small">(you)</span>' : ""}</span>
      ${isAdmin() ? `<button class="btn ghost small" data-rename="${m.id}">Rename</button>
      ${m.id !== myId ? `<button class="btn danger small" data-remove="${m.id}">Remove</button>` : ""}` : ""}</li>`).join("") || `<li class="muted">Nobody yet.</li>`;
    const form = $("#rules-form");
    if (!form.contains(document.activeElement)) {
      for (const k of Object.keys(DEFAULT_SETTINGS)) { form.elements[k].value = state.settings[k]; form.elements[k].disabled = !isAdmin(); }
    }
    $("#party-info").innerHTML = mode === "local"
      ? `<p class="muted small">You're in one-screen mode. To let everyone bid from their own phone, exit and host a party instead.</p><button class="btn ghost" data-leave>Exit one-screen mode</button>`
      : `<p class="muted small">Party code</p><div class="party-code-big">${esc(Net.code)}</div>
         <p class="muted small">${mode === "host" ? "Share the code or the invite link. People join with their name and this code. Keep this tab open: it runs the party." : "You're connected to the host's party."}</p>
         <div class="row gap wrap"><button class="btn ghost" data-copy-invite>🔗 Copy invite link</button><button class="btn danger" data-leave>${mode === "host" ? "Close party" : "Leave party"}</button></div>`;
  }

  // ---------- UI helpers ----------
  let toastTimer;
  function toast(msg, isError = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("error", isError);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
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
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast("Invite link copied!"); }
    catch { prompt("Copy this invite link:", text); }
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
    if (t.id === "btn-local") {
      e.preventDefault();
      mode = "local"; myId = null; state = loadSaved();
      saveSession({ role: "local" });
      enterApp();
      return;
    }
    if (t.classList.contains("tab")) return showView(t.dataset.view);
    if (t.dataset.goto) { e.preventDefault(); return showView(t.dataset.goto); }
    if ("leave" in t.dataset) return leaveParty();
    if ("copyInvite" in t.dataset) return copyText(inviteLink());
    if (t.dataset.nominate) return act("nominate", { playerId: t.dataset.nominate });
    if (t.dataset.bid) return act("bid", { managerId: t.dataset.bid, amount: Number(t.dataset.amount) });
    if (!isAdmin()) return;
    if (t.dataset.release) return releasePlayer(t.dataset.release);
    if (t.dataset.remove) {
      const m = managerById(t.dataset.remove);
      if (state.sales.some((s) => s.managerId === m.id)) return toast("This manager owns players. Release them first or reset the auction.", true);
      if (state.current?.leader === m.id) return toast("This manager is leading the current lot.", true);
      if (!confirm(`Remove ${m.name} from the auction?`)) return;
      checkpoint();
      if (mode === "host") Net.kick(m.id);
      state.managers = state.managers.filter((x) => x.id !== m.id);
      return commit();
    }
    if (t.dataset.rename) {
      const m = managerById(t.dataset.rename);
      const fd = await openDialog("Rename manager", `<label>Name<input name="name" maxlength="24" value="${esc(m.name)}" required></label>`);
      const name = cleanName(fd?.get("name"));
      if (!name) return;
      const clash = managerByName(name);
      if (clash && clash.id !== m.id) return toast("That name is taken.", true);
      checkpoint(); m.name = name; commit();
      return;
    }
    switch (t.id) {
      case "btn-sell": return act("sell");
      case "btn-pass": return act("pass");
      case "btn-undo": return undo();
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
        state.playersRev = (state.playersRev || 0) + 1;
        commit();
        return toast("Player added.");
      }
      case "btn-apply-ratings": return applyLatestRatings();
      case "btn-export":
        return download(`dream-team-auction-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(state, null, 2), "application/json");
      case "btn-reset-auction":
        if (!confirm("Clear all bids and sales but keep managers, rules and the player pool?")) return;
        checkpoint();
        Object.assign(state, { sales: [], passed: [], current: null, nominator: 0, log: [] });
        return commit();
      case "btn-reset-all": {
        if (!confirm("Delete EVERYTHING (sales, rules, imported players, and managers who aren't connected)?")) return;
        checkpoint();
        const keep = mode === "host" ? state.managers.filter((m) => onlineIds.has(m.id)) : [];
        state = { ...freshState(), managers: keep, playersRev: (state.playersRev || 0) + 1 };
        return commit();
      }
    }
  });

  // Export squads works for everyone.
  $("#btn-export-teams").addEventListener("click", () => {
    const lines = [["manager", "player", "position", "club", "nation", "overall", "price"].join(",")];
    for (const m of state.managers) for (const s of managerStats(m).sales) {
      const p = playerById(s.playerId);
      if (p) lines.push([m.name, p.name, p.pos, p.club, p.nation, p.ovr, s.price].map(csvCell).join(","));
    }
    download("dream-team-squads.csv", lines.join("\n"), "text/csv");
  });
  $("#btn-random").addEventListener("click", () => act("randomNominate"));

  $("#host-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = cleanName($("#host-name").value);
    if (!name) return;
    if (typeof Peer === "undefined") return setLobbyStatus("Couldn't load the networking library. Refresh the page and try again.", true);
    localStorage.setItem("dreamTeamLastName", name);
    const saved = loadSaved();
    if ((saved.sales.length || saved.managers.length) && !confirm("Continue the auction saved on this device? (Cancel starts a brand new auction.)")) {
      localStorage.removeItem(STORAGE_KEY);
    }
    Net.host(name, null);
  });
  $("#join-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = cleanName($("#join-name").value), code = cleanCode($("#join-code").value);
    if (!name || !code) return setLobbyStatus("Enter your name and the party code.", true);
    if (typeof Peer === "undefined") return setLobbyStatus("Couldn't load the networking library. Refresh the page and try again.", true);
    localStorage.setItem("dreamTeamLastName", name);
    Net.join(name, code);
  });
  $("#join-code").addEventListener("input", (e) => { e.target.value = cleanCode(e.target.value); });

  $("#add-manager").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!isAdmin()) return;
    const name = cleanName($("#manager-name").value);
    if (!name) return;
    if (managerByName(name)) return toast("That name is taken.", true);
    checkpoint();
    addManager(name);
    $("#manager-name").value = "";
    commit();
  });

  $("#rules-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!isAdmin()) return;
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
    act("bid", { managerId: $("#cb-manager").value, amount: Number($("#cb-amount").value) });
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
    if (!file || !isAdmin()) return;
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
    Object.assign(state, { players, playersRev: (state.playersRev || 0) + 1, sales: [], passed: [], current: null, nominator: 0, log: [] });
    commit();
    toast(`Imported ${players.length} players.`);
  });

  $("#backup-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file || !isAdmin()) return;
    try {
      const s = JSON.parse(await file.text());
      if (!Array.isArray(s.players) || !Array.isArray(s.managers)) throw new Error("bad file");
      checkpoint();
      const me = managerById(myId);
      state = { ...freshState(), ...s, settings: { ...DEFAULT_SETTINGS, ...s.settings }, playersRev: (state.playersRev || 0) + 1 };
      if (mode === "host" && me) { const back = managerByName(me.name) || addManager(me.name); myId = back.id; Net.refreshOnline(); }
      commit();
      toast("Backup restored.");
    } catch { toast("That isn't a valid backup file.", true); }
  });

  document.addEventListener("keydown", (e) => {
    if (isAdmin() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); }
  });

  // ---------- Boot ----------
  const session = loadSession();
  const urlParty = cleanCode(new URLSearchParams(location.search).get("party"));
  if (session?.role === "local" && !urlParty) {
    mode = "local"; state = loadSaved(); enterApp();
  } else if (session?.role === "host" && session.code && (!urlParty || urlParty === session.code)) {
    showLobby(); Net.host(session.name, session.code);
  } else if (session?.role === "guest" && session.code && (!urlParty || urlParty === session.code)) {
    showLobby(); Net.join(session.name, session.code);
  } else {
    showLobby();
  }
})();
