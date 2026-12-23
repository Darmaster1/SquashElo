(function () {
  'use strict';

  const CC = ['#15803d', '#2563eb', '#e03d2b', '#d97706', '#7c3aed', '#0891b2', '#be185d', '#65a30d', '#92400e', '#1e3a5f'];
  const TH_COLORS = ['#15803d', '#2563eb', '#e03d2b', '#d97706', '#7c3aed', '#0891b2', '#be185d', '#65a30d', '#92400e'];
  const MS_THRESHOLDS = [1050, 1100, 1150, 1200, 1300, 1400, 1500];

  let activeH2HType = 'all';
  let activePlaySec = 'record';
  let activeStatsSec = 'history';
  let activeLegendsSec = 'hof';
  let quickScoreChoice = null; // { sa, sb } for sub-15s entry
  let quickScoreMode = false;
  let selectedMuPlayers = new Set();
  let muWaitlist = [];
  let muWaitlistStorageKey = '';
  let lastMuSuggestions = [];
  let deferredPwaPrompt = null;
  let unsubscribeRealtime = null;

  const ELO = window.SquashELO;
  const DB = window.SquashDB;
  const WA = window.SquashWhatsApp;
  const PAY = window.SquashPayments;

  /* ═══════════════════════════════════════
     PWA REGISTRATION & INSTALL BANNER
  ═══════════════════════════════════════ */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('SW registration skipped:', err?.message);
      });
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;
    if (!localStorage.getItem('sq_pwa_dismissed')) {
      const b = document.getElementById('pwaBanner');
      if (b) b.style.display = 'flex';
    }
  });

  document.getElementById('btnPwaInstall')?.addEventListener('click', async () => {
    if (!deferredPwaPrompt) return;
    deferredPwaPrompt.prompt();
    await deferredPwaPrompt.userChoice;
    deferredPwaPrompt = null;
    document.getElementById('pwaBanner').style.display = 'none';
  });

  document.getElementById('btnPwaDismiss')?.addEventListener('click', () => {
    localStorage.setItem('sq_pwa_dismissed', '1');
    document.getElementById('pwaBanner').style.display = 'none';
  });

  /* ═══════════════════════════════════════
     MODAL HELPERS
  ═══════════════════════════════════════ */
  function openModal(title, html) {
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('appModal').classList.add('open');
  }
  function closeModal() {
    document.getElementById('appModal').classList.remove('open');
  }
  document.getElementById('modalClose')?.addEventListener('click', closeModal);
  document.getElementById('appModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'appModal') closeModal();
  });

  /* ═══════════════════════════════════════
     V2 COMPRESSION (Fallback Snapshot Links)
  ═══════════════════════════════════════ */
  function b64e(bin) { return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, ''); }
  function b64d(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return atob(s); }
  function bytes2bin(u8) { const C = 0x8000; let s = ''; for (let i = 0; i < u8.length; i += C) s += String.fromCharCode.apply(null, u8.subarray(i, i + C)); return s; }
  function bin2bytes(s) { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; }

  const V2E = Date.UTC(2024, 0, 1);
  const V2T = ['singles', 'doubles'], V2F = ['single', 'bo3', 'bo5'];
  const v2d2o = (d) => Math.round((Date.parse(d + 'T00:00:00Z') - V2E) / 86400000);
  const v2o2d = (o) => new Date(V2E + o * 86400000).toISOString().slice(0, 10);

  function compactV2(data) {
    const pi = {}; data.players.forEach((p, i) => { pi[p.id] = i; });
    const mi = {}; data.matches.forEach((m, i) => { mi[m.id] = i; });
    const players = data.players.map((p) => p.name);
    const matches = data.matches
      .filter((m) => (m.status || 'confirmed') === 'confirmed')
      .map((m) => [
        v2d2o(m.date),
        m.type === 'doubles' ? 1 : 0,
        V2F.indexOf(m.format),
        m.team_a.map((id) => pi[id]),
        m.team_b.map((id) => pi[id]),
        (m.games || []).length ? m.games.map((g) => [g.a, g.b]) : [[m.score_a, m.score_b, 1]],
      ]);
    const tournaments = (data.tournaments || []).map((t) => {
      const tp = {}; t.participants.forEach((pt, i) => { tp[pt.id] = i; });
      return {
        n: t.name, ty: t.type === 'doubles' ? 1 : 0, f: V2F.indexOf(t.format), d: v2d2o(t.date_created), st: t.status === 'completed' ? 1 : 0,
        pa: t.participants.map((pt) => pt.players.map((id) => pi[id] ?? 0)), lo: t.participants.map((pt) => t.losses[pt.id] || 0),
        ch: t.champion != null ? tp[t.champion] ?? null : null, ru: t.runnerUp != null ? tp[t.runnerUp] ?? null : null,
        r: (t.rounds || []).map((rnd) =>
          rnd.matches.map((m) => [
            m.p1 != null ? tp[m.p1] ?? null : null,
            m.p2 != null ? tp[m.p2] ?? null : null,
            m.winner != null ? tp[m.winner] ?? null : null,
            m.loser != null ? tp[m.loser] ?? null : null,
            m.bye ? 1 : 0,
            m.matchRef != null ? (mi[m.matchRef] ?? null) : null,
            m.group === 'L' ? 1 : 0,
            m.isGrandFinal ? 1 : 0,
            m.gfGame || 0,
          ])
        ),
      };
    });
    return { v: 2, players, matches, tournaments };
  }

  function compactV3(data) {
    const pi = {}; data.players.forEach((p, i) => { pi[p.id] = i; });
    const confirmed = data.matches.filter((m) => (m.status || 'confirmed') === 'confirmed');
    const mi = {}; confirmed.forEach((m, i) => { mi[m.id] = i; });
    const players = data.players.map((p) => p.name);
    const matches = confirmed.map((m) => [
      m.sport_id || 'squash',
      v2d2o(m.date),
      m.type === 'doubles' ? 1 : 0,
      V2F.indexOf(m.format),
      m.team_a.map((id) => pi[id]),
      m.team_b.map((id) => pi[id]),
      m.score_a,
      m.score_b,
      (m.games || []).map((g) => [g.a, g.b, g.tiebreak_a ?? null, g.tiebreak_b ?? null]),
    ]);
    const tournaments = (data.tournaments || []).map((t) => {
      const tp = {}; t.participants.forEach((pt, i) => { tp[pt.id] = i; });
      return {
        n: t.name, sp: t.sport_id || 'squash', ty: t.type === 'doubles' ? 1 : 0,
        f: V2F.indexOf(t.format), d: v2d2o(t.date_created), st: t.status === 'completed' ? 1 : 0,
        pa: t.participants.map((pt) => pt.players.map((id) => pi[id] ?? 0)),
        lo: t.participants.map((pt) => t.losses[pt.id] || 0),
        ch: t.champion != null ? tp[t.champion] ?? null : null,
        ru: t.runnerUp != null ? tp[t.runnerUp] ?? null : null,
        r: (t.rounds || []).map((rnd) => rnd.matches.map((m) => [
          m.p1 != null ? tp[m.p1] ?? null : null,
          m.p2 != null ? tp[m.p2] ?? null : null,
          m.winner != null ? tp[m.winner] ?? null : null,
          m.loser != null ? tp[m.loser] ?? null : null,
          m.bye ? 1 : 0,
          m.matchRef != null ? (mi[m.matchRef] ?? null) : null,
          m.group === 'L' ? 1 : 0,
          m.isGrandFinal ? 1 : 0,
          m.gfGame || 0,
        ])),
      };
    });
    return {
      v: 3,
      players,
      matches,
      tournaments,
      settings: {
        enabled_sports: data.settings?.enabled_sports,
        active_sport: data.settings?.active_sport,
        sport_profiles: data.settings?.sport_profiles,
      },
    };
  }

  function expandV2(c) {
    const players = c.players.map((name, i) => ({
      id: String(i), name, elo_s: 1000, elo_d: 1000, matches_played: 0, wins: 0, losses: 0,
      mp_s: 0, w_s: 0, l_s: 0, mp_d: 0, w_d: 0, l_d: 0, tournament_wins: 0,
    }));
    const matches = c.matches.map((arr, i) => {
      const [dOff, type, fmt, ta, tb, games] = arr;
      const isQuick = games && games.length === 1 && games[0][2] === 1;
      const gObjs = isQuick ? [] : (games || []).map((g) => ({ a: g[0], b: g[1] }));
      let sa = 0, sb = 0;
      if (isQuick) { sa = games[0][0]; sb = games[0][1]; }
      else { for (const g of gObjs) { if (g.a > g.b) sa++; else sb++; } }
      return {
        id: 'm' + i, date: v2o2d(dOff), type: V2T[type] || 'singles', format: V2F[fmt] || 'bo3',
        team_a: ta.map(String), team_b: tb.map(String), games: gObjs, score_a: sa, score_b: sb, status: 'confirmed',
      };
    });
    const tid = () => 't_' + Math.random().toString(36).slice(2, 9);
    const tournaments = (c.tournaments || []).map((t) => {
      const participants = t.pa.map((idxs, pi) => ({ id: String(pi), players: idxs.map(String) }));
      const losses = {}; participants.forEach((pt, i) => { losses[pt.id] = (t.lo && t.lo[i]) || 0; });
      const id = tid();
      const rounds = (t.r || []).map((rm, ri) => ({
        roundNum: ri + 1,
        matches: rm.map((m, mi) => {
          const [p1, p2, w, l, bye, mref, grp, gf, gfGame] = m;
          const o = { id: 'tm_' + ri + '_' + mi, p1: p1 == null ? null : String(p1), p2: p2 == null ? null : String(p2), winner: w == null ? null : String(w), loser: l == null ? null : String(l), bye: !!bye, matchRef: mref == null ? null : 'm' + mref };
          if (gf) { o.isGrandFinal = true; o.gfGame = gfGame || 1; } else o.group = grp ? 'L' : 'W';
          if (mref != null && matches[mref]) matches[mref].tournament_id = id;
          return o;
        }),
      }));
      if (t.st === 1 && t.ch != null) { const pl = players[Number(t.ch)]; if (pl) pl.tournament_wins++; }
      return { id, name: t.n, type: V2T[t.ty] || 'singles', format: V2F[t.f] || 'bo3', date_created: v2o2d(t.d), status: t.st === 1 ? 'completed' : 'active', participants, losses, rounds, champion: t.ch == null ? null : String(t.ch), runnerUp: t.ru == null ? null : String(t.ru) };
    });
    return { players, matches, tournaments, settings: { ...DB.DEFAULT_SETTINGS }, payments: [] };
  }

  function expandV3(c) {
    const players = c.players.map((name, i) => ({
      id: String(i), name, elo_s: 1000, elo_d: 1000, matches_played: 0, wins: 0, losses: 0,
      mp_s: 0, w_s: 0, l_s: 0, mp_d: 0, w_d: 0, l_d: 0, sport_ratings: {}, tournament_wins: 0,
    }));
    const matches = c.matches.map((arr, i) => {
      const [sport_id, dateOffset, type, format, teamA, teamB, scoreA, scoreB, games] = arr;
      return {
        id: 'm' + i,
        sport_id: sport_id || 'squash',
        date: v2o2d(dateOffset),
        type: V2T[type] || 'singles',
        format: V2F[format] || 'bo3',
        team_a: teamA.map(String),
        team_b: teamB.map(String),
        games: (games || []).map((g) => ({
          a: g[0], b: g[1],
          ...(g[2] == null ? {} : { tiebreak_a: g[2], tiebreak_b: g[3] }),
        })),
        score_a: scoreA,
        score_b: scoreB,
        status: 'confirmed',
      };
    });
    const tid = () => 't_' + Math.random().toString(36).slice(2, 9);
    const tournaments = (c.tournaments || []).map((t) => {
      const participants = t.pa.map((indexes, index) => ({ id: String(index), players: indexes.map(String) }));
      const losses = {}; participants.forEach((participant, index) => { losses[participant.id] = t.lo[index] || 0; });
      const id = tid();
      const rounds = (t.r || []).map((matchesInRound, roundIndex) => ({
        roundNum: roundIndex + 1,
        matches: matchesInRound.map((match, matchIndex) => {
          const [p1, p2, winner, loser, bye, matchRef, group, grandFinal, finalGame] = match;
          const result = {
            id: 'tm_' + roundIndex + '_' + matchIndex,
            p1: p1 == null ? null : String(p1),
            p2: p2 == null ? null : String(p2),
            winner: winner == null ? null : String(winner),
            loser: loser == null ? null : String(loser),
            bye: !!bye,
            matchRef: matchRef == null ? null : 'm' + matchRef,
          };
          if (grandFinal) {
            result.isGrandFinal = true;
            result.gfGame = finalGame || 1;
          } else result.group = group ? 'L' : 'W';
          if (matchRef != null && matches[matchRef]) matches[matchRef].tournament_id = id;
          return result;
        }),
      }));
      if (t.st === 1 && t.ch != null && players[Number(t.ch)]) {
        players[Number(t.ch)].tournament_wins++;
      }
      return {
        id, name: t.n, sport_id: t.sp || 'squash', type: V2T[t.ty] || 'singles',
        format: V2F[t.f] || 'bo3', date_created: v2o2d(t.d),
        status: t.st === 1 ? 'completed' : 'active', participants, losses, rounds,
        champion: t.ch == null ? null : String(t.ch), runnerUp: t.ru == null ? null : String(t.ru),
      };
    });
    return {
      players, matches, tournaments,
      settings: DB.normalizeSettings(c.settings),
      payments: [],
    };
  }

  async function compressData(obj) {
    const json = JSON.stringify(compactV3(obj));
    if (typeof CompressionStream !== 'undefined') {
      try {
        const cs = new CompressionStream('deflate-raw');
        const w = cs.writable.getWriter();
        w.write(new TextEncoder().encode(json)); w.close();
        const buf = await new Response(cs.readable).arrayBuffer();
        return 'z:' + b64e(bytes2bin(new Uint8Array(buf)));
      } catch (_) {}
    }
    return 'p:' + b64e(bytes2bin(new TextEncoder().encode(json)));
  }

  async function decompressData(encoded) {
    if (!encoded) throw new Error('empty');
    let json;
    if (encoded.startsWith('z:')) {
      const bytes = bin2bytes(b64d(encoded.slice(2)));
      const ds = new DecompressionStream('deflate-raw');
      const w = ds.writable.getWriter(); w.write(bytes); w.close();
      json = await new Response(ds.readable).text();
    } else if (encoded.startsWith('p:')) {
      json = new TextDecoder().decode(bin2bytes(b64d(encoded.slice(2))));
    } else throw new Error('Unknown encoding');
    const parsed = JSON.parse(json);
    if (parsed.v === 3) {
      return ELO.recalcAllData(expandV3(parsed));
    }
    if (parsed.v === 2) {
      const expanded = expandV2(parsed);
      return ELO.recalcAllData(expanded);
    }
    return parsed;
  }

  /* ═══════════════════════════════════════
     STATE & URL
  ═══════════════════════════════════════ */
  const S = {
    slug: null,
    name: null,
    activeSport: 'squash',
    viewMode: false,
    urlData: null,
    confirmTarget: null,
    storageSource: 'local',
    isCreator: false,
    adminUnlocked: false,
    data: { players: [], matches: [], tournaments: [], payments: [], settings: DB.defaultSettings(), admin_pin_hash: null },
  };

  function urlParams() {
    const p = new URLSearchParams(location.search);
    const h = location.hash;
    let data = '';
    if (h.startsWith('#d=')) data = h.slice(3);
    return { group: p.get('group') || '', mode: p.get('mode') || '', confirm: p.get('confirm') || '', data };
  }

  function buildURL(slug, mode, enc) {
    const p = new URLSearchParams();
    p.set('group', slug);
    if (mode) p.set('mode', mode);
    const base = `${location.origin}${location.pathname}?${p}`;
    return enc ? `${base}#d=${enc}` : base;
  }

  async function buildGroupShareUrl(mode = 'view') {
    if (S.storageSource === 'cloud' && DB.isCloudEnabled()) {
      return WA.baseGroupUrl(S.slug, mode === 'view' ? 'view' : '');
    }
    const enc = await compressData(S.data);
    return buildURL(S.slug, mode === 'view' ? 'view' : '', enc);
  }

  function persistLocal() {
    if (S.viewMode && S.urlData) return;
    DB.saveLocalSnapshot(S.slug, S.name, S.data);
  }

  /* ═══════════════════════════════════════
     HELPERS & ADMIN PIN GUARD
  ═══════════════════════════════════════ */
  const esc = (s) => { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; };
  const getP = (id) => S.data.players.find((p) => p.id === id);
  const getPByName = (n) => S.data.players.find((p) => p.name.toLowerCase() === n.toLowerCase());
  const genId = () => 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const genMId = () => 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const getPElo = (p, type) => ELO.getPElo(p, type, S.activeSport);
  const getPlayerStats = (p) => ELO.getStats(p, S.activeSport);
  const confidenceLabel = (player, type, sportId = S.activeSport) => {
    const played = ELO.getTypeStats(player, type, sportId).played;
    return played < 5 ? 'Provisional' : played < 20 ? 'Building' : 'Established';
  };
  const confidenceBadge = (player, type, sportId = S.activeSport) => {
    const label = confidenceLabel(player, type, sportId);
    const cls = label === 'Provisional' ? 'provisional' : label === 'Established' ? 'established' : '';
    const played = ELO.getTypeStats(player, type, sportId).played;
    const meaning = label === 'Provisional' ? 'fewer than 5 matches' : label === 'Building' ? '5–19 matches' : '20 or more matches';
    return `<span class="rating-confidence ${cls}" title="${label}: ${meaning}; based on ${played} ${type} matches in this sport">${label}</span>`;
  };
  const calcStreak = (pid, type = null) => ELO.calcStreakFromMatches(S.data.matches, pid, type, S.activeSport);
  const activeMatches = () => S.data.matches.filter((m) => (m.sport_id || 'squash') === S.activeSport);
  const confirmedMatches = () => activeMatches().filter((m) => (m.status || 'confirmed') === 'confirmed');
  const pendingMatches = () => activeMatches().filter((m) => m.status === 'pending');
  const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
  const slugify = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 29).replace(/-$/g, '');
  function randomCodeSuffix() {
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => CODE_CHARS[byte % CODE_CHARS.length]).join('');
  }
  function generatedGroupCode(name, suffix) {
    return `${slugify(name) || 'group'}-${suffix}`.slice(0, 40);
  }

  function renderSportSwitcher() {
    const settings = DB.normalizeSettings(S.data.settings);
    S.data.settings = settings;
    const enabled = SquashSports.listEnabled(settings);
    if (!enabled.some((sport) => sport.id === S.activeSport)) {
      S.activeSport = enabled[0].id;
    }
    const select = document.getElementById('activeSportSelect');
    if (select) {
      select.innerHTML = enabled.map((sport) => `<option value="${esc(sport.id)}">${esc(sport.name)}</option>`).join('');
      select.value = S.activeSport;
    }
    const switcher = document.getElementById('sportSwitcher');
    if (switcher) switcher.style.display = enabled.length > 1 ? 'flex' : 'none';
    const profile = SquashSports.getProfile(settings, S.activeSport);
    const note = document.getElementById('sportScoringInfo');
    if (note) {
      note.innerHTML = `<strong>${esc(profile.name)}:</strong> ${profile.scoring.kind === 'sets'
        ? `sets to ${profile.scoring.gamesToWin} games (win by ${profile.scoring.setWinBy}; tie-break at ${profile.scoring.tiebreakAt}–${profile.scoring.tiebreakAt}; ${profile.scoring.deuceRule} games)`
        : `${profile.scoring.pointsToWin} points per game, win by ${profile.scoring.winBy}${profile.scoring.cap ? ` (cap ${profile.scoring.cap})` : ''}`}. Singles and doubles ratings are separate for each sport.`;
    }
  }

  async function requireAdminPin(actionLabel = 'perform this admin action') {
    if (!S.data.admin_pin_hash || S.adminUnlocked) return true;
    const pin = prompt(`Enter Group Admin PIN to ${actionLabel}:`);
    if (pin === null) return false;
    const h = await DB.sha256Hex(pin.trim());
    if (h === S.data.admin_pin_hash) {
      S.adminUnlocked = true;
      toast('🔓 Admin unlocked for this session');
      return true;
    }
    alert('Incorrect Admin PIN.');
    return false;
  }

  /* ═══════════════════════════════════════
     MATCH OPERATIONS (Immutable Ledger)
  ═══════════════════════════════════════ */
  function recalcAll() {
    invalidateSC();
    ELO.recalcAllData(S.data);
    persistLocal();
  }

  async function recordMatch(raw) {
    invalidateSC();
    const requireConf = Boolean(S.data.settings?.require_confirmation) && !raw.tournament_id;
    const status = raw.status || (requireConf ? 'pending' : 'confirmed');
    const id = raw.id || genMId();
    const confHistory = confirmedMatches();
    const m = ELO.processMatch({ ...raw, id, status, sport_id: raw.sport_id || S.activeSport }, S.data.players, confHistory, S.data.settings);
    if (status === 'confirmed') {
      ELO.applyMatchToPlayers(m, S.data.players);
    }
    S.data.matches.push(m);
    persistLocal();
    if (!S.viewMode) {
      await DB.saveMatch(S.slug, S.name, m, S.data);
    }
    return m;
  }

  async function confirmPendingMatch(mid, confirmedBy = 'Opponent') {
    const m = S.data.matches.find((x) => x.id === mid);
    if (!m || m.status !== 'pending') return false;
    m.status = 'confirmed';
    m.confirmed_by = confirmedBy;
    recalcAll();
    if (!S.viewMode) {
      await DB.saveMatch(S.slug, S.name, m, S.data);
    }
    toast('✅ Match confirmed & ELO updated!');
    refreshAll();
    return true;
  }

  async function deleteMatch(mid) {
    invalidateSC();
    const idx = S.data.matches.findIndex((m) => m.id === mid);
    if (idx === -1) return false;
    S.data.matches.splice(idx, 1);
    recalcAll();
    if (!S.viewMode) {
      await DB.deleteMatchById(S.slug, S.name, mid, S.data);
    }
    return true;
  }

  async function updateMatch(mid, updates) {
    invalidateSC();
    const idx = S.data.matches.findIndex((m) => m.id === mid);
    if (idx === -1) return false;
    S.data.matches[idx] = { ...S.data.matches[idx], ...updates };
    recalcAll();
    const updated = S.data.matches.find((m) => m.id === mid);
    if (!S.viewMode) {
      await DB.saveMatch(S.slug, S.name, updated, S.data);
    }
    return true;
  }

  /* ═══════════════════════════════════════
     TRANSPARENT ELO BREAKDOWN MODAL
  ═══════════════════════════════════════ */
  window._showEloBreakdown = function (mid, pid) {
    const m = S.data.matches.find((x) => x.id === mid);
    const p = getP(pid);
    if (!m || !p) return;
    const bk = m.elo_breakdown?.[pid];
    if (!bk) {
      const ch = m.elo_changes?.[pid] ?? 0;
      openModal(`${p.name} — ELO Delta`, `<div class="bk-row"><span>Total ELO Change</span><span class="bk-val">${ch > 0 ? '+' : ''}${ch}</span></div><p style="font-size:.76rem;color:var(--txt3);margin-top:8px;">Detailed breakdown is recorded for all newly logged & recalculated matches.</p>`);
      return;
    }
    const fmtDelta = (v) => `${v > 0 ? '+' : ''}${v}`;
    openModal(
      `📊 ${p.name} — ELO Breakdown`,
      `<div style="margin-bottom:10px;font-size:.76rem;color:var(--txt2)">
        ${m.type === 'doubles' ? 'Doubles' : 'Singles'} · ${m.format.toUpperCase()} · ${m.date}
        ${bk.selfProv ? ' · <span class="badge b-prov">🛡️ Provisional</span>' : ''}
      </div>
      <div class="bk-row"><span>Rating Before</span><span class="bk-val">${bk.playerEloBefore}</span></div>
      <div class="bk-row"><span>Opponent Avg ELO</span><span class="bk-val">${bk.oppEloAvg}</span></div>
      <div class="bk-row"><span>Expected Win %</span><span class="bk-val">${bk.expectedPct}%</span></div>
      <div class="bk-row"><span>K-Factor (${bk.provReason})</span><span class="bk-val">K = ${bk.kEff}</span></div>
      <div class="bk-row"><span>Base Formula</span><span class="bk-val">K × (${bk.isWin ? '1' : '0'} − ${bk.expectedScore ?? `${bk.expectedPct}%`}) = ${fmtDelta(bk.baseDelta)}</span></div>
      ${bk.underdogBonus ? `<div class="bk-row"><span>🐶 Underdog Bonus</span><span class="bk-val">+${bk.underdogBonus}</span></div>` : ''}
      ${bk.streakBonus ? `<div class="bk-row"><span>🔥 Streak Bonus</span><span class="bk-val">+${bk.streakBonus}</span></div>` : ''}
      ${bk.nilBonus ? `<div class="bk-row"><span>💀 7-Nil Bonus</span><span class="bk-val">+${bk.nilBonus}</span></div>` : ''}
      ${bk.sweepBonus ? `<div class="bk-row"><span>⚡ Sweep Bonus</span><span class="bk-val">+${bk.sweepBonus}</span></div>` : ''}
      ${bk.marginDelta ? `<div class="bk-row"><span>📊 Point Margin</span><span class="bk-val">${fmtDelta(bk.marginDelta)}</span></div>` : ''}
      <div class="bk-row" style="border-top:2px solid var(--bdr);margin-top:4px;padding-top:9px;">
        <strong>Net ELO Change</strong>
        <span class="bk-val" style="color:${bk.total >= 0 ? '#16a34a' : 'var(--danger)'}">${fmtDelta(bk.total)}</span>
      </div>`
    );
  };

  window._showMatchBreakdown = function (mid) {
    const m = S.data.matches.find((x) => x.id === mid);
    if (!m) return;
    const players = [...m.team_a, ...m.team_b].map((pid) => {
      const p = getP(pid);
      const bk = m.elo_breakdown?.[pid];
      const change = m.elo_changes?.[pid] ?? 0;
      if (!p) return '';
      if (!bk) {
        return `<div class="bk-player"><strong>${esc(p.name)}</strong><div class="bk-row"><span>ELO change</span><span class="bk-val">${change > 0 ? '+' : ''}${change}</span></div><p style="font-size:.74rem;color:var(--txt3)">Detailed calculation is unavailable for this older match.</p></div>`;
      }
      const fmtDelta = (v) => `${v > 0 ? '+' : ''}${v}`;
      return `<div class="bk-player">
        <strong>${esc(p.name)} ${bk.isWin ? '· Win' : '· Loss'}</strong>
        <div class="bk-row"><span>Rating before</span><span class="bk-val">${bk.playerEloBefore}</span></div>
        <div class="bk-row"><span>Opponent average</span><span class="bk-val">${bk.oppEloAvg}</span></div>
        <div class="bk-row"><span>Expected result</span><span class="bk-val">${bk.expectedPct}%</span></div>
        <div class="bk-row"><span>K factor (${bk.provReason})</span><span class="bk-val">${bk.kEff}</span></div>
        <div class="bk-row"><span>Base: K × (actual − expected)</span><span class="bk-val">${bk.kEff} × (${bk.isWin ? '1' : '0'} − ${bk.expectedScore ?? `${bk.expectedPct}%`}) = ${fmtDelta(bk.baseDelta)}</span></div>
        ${bk.underdogBonus ? `<div class="bk-row"><span>Underdog bonus</span><span class="bk-val">+${bk.underdogBonus}</span></div>` : ''}
        ${bk.streakBonus ? `<div class="bk-row"><span>Streak bonus</span><span class="bk-val">+${bk.streakBonus}</span></div>` : ''}
        ${bk.nilBonus ? `<div class="bk-row"><span>7-Nil bonus</span><span class="bk-val">+${bk.nilBonus}</span></div>` : ''}
        ${bk.sweepBonus ? `<div class="bk-row"><span>Sweep bonus</span><span class="bk-val">+${bk.sweepBonus}</span></div>` : ''}
        ${bk.marginDelta ? `<div class="bk-row"><span>Point margin</span><span class="bk-val">${fmtDelta(bk.marginDelta)}</span></div>` : ''}
        <div class="bk-row"><strong>Net ELO change</strong><span class="bk-val">${fmtDelta(bk.total)}</span></div>
      </div>`;
    }).join('');
    openModal(`🧮 Match ELO calculation · ${m.date}`, `<div class="bk-match">${players}</div>`);
  };

  window._editMatch = async function (mid) {
    if (S.viewMode || !(await requireAdminPin('edit a match'))) return;
    const match = S.data.matches.find((m) => m.id === mid);
    if (!match) return;
    if (match.tournament_id) {
      toast('Edit tournament scores from the tournament bracket.');
      return;
    }

    const option = (selectedId) => S.data.players
      .map((p) => `<option value="${esc(p.id)}" ${p.id === selectedId ? 'selected' : ''}>${esc(p.name)}</option>`)
      .join('');
    const playerField = (label, id, selectedId) => `<div class="fg"><label for="${id}">${label}</label><select id="${id}"><option value="">— Select —</option>${option(selectedId)}</select></div>`;
    const formatOptions = ['bo5', 'bo3', 'single'].map((format) => {
      const label = format === 'single' ? 'Single Game' : format === 'bo5' ? 'Best of 5' : 'Best of 3';
      return `<option value="${format}" ${match.format === format ? 'selected' : ''}>${label}</option>`;
    }).join('');
    const matchProfile = SquashSports.getProfile(S.data.settings, match.sport_id);
    const teams = match.type === 'doubles'
      ? `<div class="edit-team-grid">
          <div class="team-box"><div class="team-lbl">Team A</div><div class="col">${playerField('A1', 'editPlayerA1', match.team_a[0])}${playerField('A2', 'editPlayerA2', match.team_a[1])}</div></div>
          <div class="team-box"><div class="team-lbl">Team B</div><div class="col">${playerField('B1', 'editPlayerB1', match.team_b[0])}${playerField('B2', 'editPlayerB2', match.team_b[1])}</div></div>
        </div>`
      : `<div class="edit-team-grid">${playerField('Player A', 'editPlayerA1', match.team_a[0])}${playerField('Player B', 'editPlayerB1', match.team_b[0])}</div>`;
    const quickScore = !match.games?.length;
    const scoreFields = quickScore
      ? `<div class="edit-team-grid">
          <div class="fg"><label for="editScoreA">Team A wins</label><input id="editScoreA" type="number" min="0" max="5" value="${match.score_a}"></div>
          <div class="fg"><label for="editScoreB">Team B wins</label><input id="editScoreB" type="number" min="0" max="5" value="${match.score_b}"></div>
        </div>`
      : `<div class="edit-game-list">${Array.from({ length: 5 }, (_, i) => {
          const game = match.games[i] || {};
          const shown = i < (match.format === 'bo5' ? 5 : match.format === 'single' ? 1 : 3);
          const hasTiebreak = matchProfile.scoring.kind === 'sets';
          return `<div class="edit-game-row ${hasTiebreak ? 'has-tiebreak' : ''}" data-edit-game="${i + 1}" ${shown ? '' : 'hidden'}>
            <span>Game ${i + 1}</span><input aria-label="Game ${i + 1} team A score" id="editGameA${i + 1}" type="number" min="0" value="${game.a ?? ''}">
            <span>–</span><input aria-label="Game ${i + 1} team B score" id="editGameB${i + 1}" type="number" min="0" value="${game.b ?? ''}">
            ${hasTiebreak ? `<input aria-label="Game ${i + 1} tiebreak team A score" id="editTbA${i + 1}" type="number" min="0" placeholder="TB A" value="${game.tiebreak_a ?? ''}">
            <input aria-label="Game ${i + 1} tiebreak team B score" id="editTbB${i + 1}" type="number" min="0" placeholder="TB B" value="${game.tiebreak_b ?? ''}">` : ''}
          </div>`;
        }).join('')}</div>`;
    openModal('Edit recorded match', `<div class="match-edit-form">
      <p class="edit-hint">${match.type === 'doubles' ? 'Doubles' : 'Singles'} · ${esc(matchProfile.name)}${quickScore ? ' · Quick score' : ' · Detailed score'}</p>
      <div class="fg"><label for="editMatchDate">Date</label><input id="editMatchDate" type="date" value="${esc(match.date)}"></div>
      <div class="fg"><label for="editMatchFormat">Format</label><select id="editMatchFormat">${formatOptions}</select></div>
      ${teams}
      <div class="slabel">Score</div>${scoreFields}
      <p class="edit-hint">Saving recalculates ratings for this and later matches.</p>
      <div id="editMatchError" class="edit-error" role="alert"></div>
      <div class="row"><button class="btn btn-p" id="btnSaveMatchEdit">Save changes</button><button class="btn btn-ghost" id="btnCancelMatchEdit">Cancel</button></div>
    </div>`);

    const formatSelect = document.getElementById('editMatchFormat');
    if (!quickScore) formatSelect.addEventListener('change', () => {
      const maxGames = formatSelect.value === 'bo5' ? 5 : formatSelect.value === 'single' ? 1 : 3;
      document.querySelectorAll('.edit-game-row').forEach((row) => {
        row.hidden = Number(row.dataset.editGame) > maxGames;
      });
    });
    document.getElementById('btnCancelMatchEdit').addEventListener('click', closeModal);
    document.getElementById('btnSaveMatchEdit').addEventListener('click', async () => {
      const errorEl = document.getElementById('editMatchError');
      const fail = (message) => { errorEl.textContent = message; };
      const format = formatSelect.value;
      const winTarget = format === 'bo5' ? 3 : format === 'bo3' ? 2 : 1;
      const teamA = match.type === 'doubles'
        ? ['editPlayerA1', 'editPlayerA2'].map((id) => document.getElementById(id).value)
        : [document.getElementById('editPlayerA1').value];
      const teamB = match.type === 'doubles'
        ? ['editPlayerB1', 'editPlayerB2'].map((id) => document.getElementById(id).value)
        : [document.getElementById('editPlayerB1').value];
      if ([...teamA, ...teamB].some((id) => !id)) return fail('Select every player.');
      if (new Set([...teamA, ...teamB]).size !== teamA.length + teamB.length) return fail('Each player must be unique.');
      const date = document.getElementById('editMatchDate').value;
      if (!date) return fail('Choose a match date.');

      let games = [], scoreA = 0, scoreB = 0;
      if (quickScore) {
        scoreA = Number(document.getElementById('editScoreA').value);
        scoreB = Number(document.getElementById('editScoreB').value);
        if (!Number.isInteger(scoreA) || !Number.isInteger(scoreB) || scoreA < 0 || scoreB < 0 ||
            (scoreA !== winTarget && scoreB !== winTarget) || scoreA === scoreB) {
          return fail(`A quick score must show a winner reaching ${winTarget}.`);
        }
      } else {
        const profile = SquashSports.getProfile(S.data.settings, match.sport_id);
        const maxGames = format === 'bo5' ? 5 : format === 'single' ? 1 : 3;
        for (let i = 1; i <= maxGames; i++) {
          const aText = document.getElementById(`editGameA${i}`).value;
          const bText = document.getElementById(`editGameB${i}`).value;
          if (!aText && !bText) {
            if (i <= winTarget) return fail(`Fill in at least ${winTarget} game scores.`);
            break;
          }
          if (!aText || !bText) return fail(`Enter both scores for game ${i}.`);
          const a = Number(aText), b = Number(bText);
          if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return fail(`Game ${i} scores must be whole numbers.`);
          let gameWinner;
          const game = { a, b };
          if (profile.scoring.kind === 'sets') {
            const tbA = document.getElementById(`editTbA${i}`).value;
            const tbB = document.getElementById(`editTbB${i}`).value;
            const tiebreakA = tbA === '' ? undefined : Number(tbA);
            const tiebreakB = tbB === '' ? undefined : Number(tbB);
            const needsTiebreak = Math.max(a, b) === profile.scoring.tiebreakAt + 1 &&
              Math.min(a, b) === profile.scoring.tiebreakAt;
            if (!needsTiebreak && (tbA !== '' || tbB !== '')) {
              return fail(`Game ${i} does not need a tiebreak score.`);
            }
            gameWinner = SquashSports.setWinner(a, b, tiebreakA, tiebreakB, profile.scoring);
            if (!gameWinner) return fail(`Game ${i} needs a valid set score and tiebreak, if required.`);
            if (Number.isInteger(tiebreakA) && Number.isInteger(tiebreakB)) {
              game.tiebreak_a = tiebreakA;
              game.tiebreak_b = tiebreakB;
            }
          } else {
            if (!SquashSports.isWinningRallyGame(a, b, profile.scoring)) return fail(`Game ${i} score is not valid for ${profile.name}.`);
            gameWinner = a > b ? 'a' : 'b';
          }
          games.push(game);
          if (gameWinner === 'a') scoreA++;
          else scoreB++;
          if (scoreA === winTarget || scoreB === winTarget) {
            const laterScores = Array.from({ length: maxGames - i }, (_, j) => i + j + 1)
              .some((n) => document.getElementById(`editGameA${n}`).value || document.getElementById(`editGameB${n}`).value);
            if (laterScores) return fail('Remove scores entered after the match was decided.');
            break;
          }
        }
        if (scoreA !== winTarget && scoreB !== winTarget) return fail(`The winner must reach ${winTarget} games.`);
      }

      if (!confirm('Save these changes and recalculate ELO for later matches?')) return;
      try {
        const saved = await updateMatch(mid, {
          date,
          format,
          team_a: teamA,
          team_b: teamB,
          games,
          score_a: scoreA,
          score_b: scoreB,
        });
        if (!saved) return;
        closeModal();
        refreshAll();
        toast('Match updated and ratings recalculated.');
      } catch (err) {
        closeModal();
        refreshAll();
        toast('⚠️ Match saved locally; cloud sync issue: ' + err.message);
      }
    });
  };

  /* ═══════════════════════════════════════
     STATS COMPUTATION (Confirmed matches only)
  ═══════════════════════════════════════ */
  function buildHistory(pid, type) {
    let elo = 1000;
    const hist = [{ x: 0, elo: 1000 }];
    const sorted = [...confirmedMatches()].filter((m) => !type || m.type === type).sort((a, b) => new Date(a.date) - new Date(b.date));
    for (const m of sorted) {
      const ch = m.elo_changes?.[pid];
      if (ch !== undefined) {
        elo += ch;
        hist.push({ x: hist.length, elo, date: m.date });
      }
    }
    return hist;
  }

  function getRecentForm(pid, n = 5) {
    const sorted = [...confirmedMatches()]
      .filter((m) => [...m.team_a, ...m.team_b].includes(pid))
      .sort((a, b) => new Date(a.date) - new Date(b.date));
    return sorted.slice(-n).map((m) => {
      const onA = m.team_a.includes(pid);
      return (onA && m.winner === 'a') || (!onA && m.winner === 'b') ? 'W' : 'L';
    });
  }

  function computeH2H(type) {
    const pids = S.data.players.map((p) => p.id);
    const h = {};
    for (const a of pids) { h[a] = {}; for (const b of pids) if (a !== b) h[a][b] = { w: 0, l: 0 }; }
    for (const m of confirmedMatches()) {
      if (type && type !== 'all' && m.type !== type) continue;
      const wT = m.winner === 'a' ? m.team_a : m.team_b, lT = m.winner === 'a' ? m.team_b : m.team_a;
      for (const wp of wT) for (const lp of lT) { if (h[wp]?.[lp] !== undefined) h[wp][lp].w++; if (h[lp]?.[wp] !== undefined) h[lp][wp].l++; }
    }
    return h;
  }

  function computePartnerships() {
    const pairs = new Map();
    for (const m of confirmedMatches()) {
      if (m.type !== 'doubles') continue;
      for (const team of [m.team_a, m.team_b]) {
        const [p1, p2] = [...team].sort();
        const key = p1 + ':' + p2;
        if (!pairs.has(key)) pairs.set(key, { pids: [p1, p2], mp: 0, w: 0, l: 0, streak: 0, maxStreak: 0 });
        const pr = pairs.get(key);
        pr.mp++;
        const isA = m.team_a.includes(p1) && m.team_a.includes(p2);
        const won = (isA && m.winner === 'a') || (!isA && m.winner === 'b');
        if (won) { pr.w++; pr.streak++; pr.maxStreak = Math.max(pr.maxStreak, pr.streak); }
        else { pr.l++; pr.streak = 0; }
      }
    }
    return [...pairs.values()].sort((a, b) => b.mp - a.mp);
  }

  /* ═══════════════════════════════════════
     CHART DRAWING
  ═══════════════════════════════════════ */
  function drawEloChart(svgId, pids, type) {
    const svg = document.getElementById(svgId); if (!svg) return;
    svg.innerHTML = '';
    const W = 780, H = 278, pad = { l: 58, r: 18, t: 16, b: 36 };
    const cW = W - pad.l - pad.r, cH = H - pad.t - pad.b;
    const e = (tag, attrs, txt) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
      if (txt != null) el.textContent = txt;
      return el;
    };

    const validPids = pids.filter((pid) => getP(pid));
    const cm = confirmedMatches();
    if (!cm.length || !validPids.length) {
      svg.appendChild(e('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: '#aaa', 'font-size': 13, 'font-family': 'sans-serif' }, 'No match data — record some matches first'));
      return;
    }

    const hists = {}; let minE = 9999, maxE = -9999;
    for (const pid of validPids) {
      hists[pid] = buildHistory(pid, type);
      for (const pt of hists[pid]) { minE = Math.min(minE, pt.elo); maxE = Math.max(maxE, pt.elo); }
    }
    if (minE === 9999) { minE = 950; maxE = 1050; }
    minE = Math.floor(minE / 50) * 50 - 25; maxE = Math.ceil(maxE / 50) * 50 + 25;
    const maxX = Math.max(...validPids.map((pid) => hists[pid].length - 1), 1);
    const xs = (x) => pad.l + (x / maxX) * cW;
    const ys = (elo) => pad.t + cH - ((elo - minE) / (maxE - minE)) * cH;

    svg.appendChild(e('rect', { x: 0, y: 0, width: W, height: H, fill: '#f8faf9', rx: 6 }));
    for (let elo = minE; elo <= maxE; elo += 50) {
      const y = ys(elo);
      svg.appendChild(e('line', { x1: pad.l, y1: y, x2: W - pad.r, y2: y, stroke: elo === 1000 ? '#86efac' : '#e0e6e2', 'stroke-width': elo === 1000 ? 1.5 : 1, 'stroke-dasharray': elo === 1000 ? '4,3' : '' }));
      svg.appendChild(e('text', { x: pad.l - 5, y: y + 4, 'text-anchor': 'end', fill: '#9ca3af', 'font-size': 10, 'font-family': 'monospace' }, elo));
    }
    const xStep = maxX <= 5 ? 1 : maxX <= 15 ? 2 : maxX <= 30 ? 5 : 10;
    for (let xi = 0; xi <= maxX; xi += xStep) {
      const x = xs(xi);
      svg.appendChild(e('line', { x1: x, y1: pad.t, x2: x, y2: pad.t + cH, stroke: '#e0e6e2', 'stroke-width': 1 }));
      svg.appendChild(e('text', { x, y: H - pad.b + 13, 'text-anchor': 'middle', fill: '#9ca3af', 'font-size': 9 }, xi));
    }
    svg.appendChild(e('line', { x1: pad.l, y1: pad.t, x2: pad.l, y2: pad.t + cH, stroke: '#cdd5d0', 'stroke-width': 1.5 }));
    svg.appendChild(e('line', { x1: pad.l, y1: pad.t + cH, x2: W - pad.r, y2: pad.t + cH, stroke: '#cdd5d0', 'stroke-width': 1.5 }));
    svg.appendChild(e('text', { x: pad.l + cW / 2, y: H - 3, 'text-anchor': 'middle', fill: '#b0b8b4', 'font-size': 9 }, `${type} matches played`));

    validPids.forEach((pid, ci) => {
      const hist = hists[pid]; const color = CC[ci % CC.length];
      if (hist.length < 1) return;
      const pts = hist.map((pt) => `${xs(pt.x)},${ys(pt.elo)}`).join(' ');
      if (hist.length > 1) {
        svg.appendChild(e('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: 0.18 }));
        svg.appendChild(e('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      }
      for (let i = 1; i < hist.length; i++) {
        svg.appendChild(e('circle', { cx: xs(hist[i].x), cy: ys(hist[i].elo), r: 3.5, fill: color, stroke: '#fff', 'stroke-width': 1.5 }));
      }
      const last = hist[hist.length - 1];
      const labelX = Math.min(xs(last.x) + 6, W - pad.r - 26);
      svg.appendChild(e('text', { x: labelX, y: ys(last.elo) + 4, fill: color, 'font-size': 10, 'font-weight': 700, 'font-family': 'monospace' }, last.elo));
    });
  }

  /* ═══════════════════════════════════════
     PENDING CONFIRMATIONS RENDER
  ═══════════════════════════════════════ */
  function renderPendingBanners() {
    const pends = pendingMatches();
    const html = !pends.length
      ? ''
      : `<div class="pending-card">
          <div style="font-weight:800;font-size:.86rem;color:#7a5c00;margin-bottom:6px">⏳ Pending Match Confirmations (${pends.length})</div>
          ${pends
            .map((m) => {
              const tA = m.team_a.map((id) => getP(id)?.name || '?').join(' & ');
              const tB = m.team_b.map((id) => getP(id)?.name || '?').join(' & ');
              const w = m.winner === 'a' ? tA : tB;
              const sc = (m.games || []).length
                ? m.games.map((g) => `${g.a}-${g.b}${Number.isInteger(g.tiebreak_a) ? ` (${g.tiebreak_a}-${g.tiebreak_b})` : ''}`).join(', ')
                : `${m.score_a}-${m.score_b} sets`;
              const acts = S.viewMode
                ? '<span class="badge b-pend">Awaiting confirmation</span>'
                : `<div class="row" style="gap:6px">
                    <button class="btn btn-p btn-xs" onclick="window._confirmMatch('${m.id}')">✅ Confirm</button>
                    <button class="btn btn-wa btn-xs" onclick="window._waShareMatch('${m.id}')">💬 WhatsApp</button>
                    <button class="btn btn-danger btn-xs" onclick="window._delMatch('${m.id}')">✕ Void</button>
                  </div>`;
              return `<div class="pending-row">
                <div>
                  <div style="font-weight:700;font-size:.82rem">🏆 ${esc(w)} (${sc}) <span style="color:var(--txt3);font-weight:500">· ${m.date}</span></div>
                  <div style="font-size:.72rem;color:var(--txt2)">${esc(tA)} vs ${esc(tB)}</div>
                </div>
                ${acts}
              </div>`;
            })
            .join('')}
        </div>`;

    const hw = document.getElementById('pendingBannerWrap');
    const pw = document.getElementById('pendingPlayWrap');
    if (hw) hw.innerHTML = html;
    if (pw) pw.innerHTML = html;
  }

  window._confirmMatch = async function (mid) {
    if (S.viewMode) return;
    await confirmPendingMatch(mid, 'Group Member');
  };
  window._waShareMatch = async function (mid) {
    const m = S.data.matches.find((x) => x.id === mid);
    if (!m) return;
    try {
      const url = await buildGroupShareUrl('view');
      WA.shareMatchResult(S.slug, S.name, m, S.data.players, url);
    } catch (error) {
      toast('⚠️ Could not generate a view-only share link: ' + error.message);
    }
  };
  window._shareMatchCard = async function (mid) {
    const match = S.data.matches.find((entry) => entry.id === mid);
    if (!match) return;
    try {
      const result = await WA.shareMatchCard(S.name, match, S.data.players);
      toast(result === 'shared' ? 'Match card shared.' : 'Match card downloaded.');
    } catch (error) {
      if (error?.name === 'AbortError') return;
      console.error('Could not create or share match card:', error);
      toast('⚠️ Could not create match card: ' + error.message);
    }
  };

  /* ═══════════════════════════════════════
     HOME & PLAY RENDERING
  ═══════════════════════════════════════ */
  function fillSelects(type) {
    type = type || 'singles';
    ['sPA', 'sPB', 'dA1', 'dA2', 'dB1', 'dB2'].forEach((sid) => {
      const el = document.getElementById(sid); if (!el) return;
      const cur = el.value;
      el.innerHTML = '<option value="">— Select player —</option>';
      S.data.players.forEach((p) => {
        const elo = getPElo(p, type);
        el.innerHTML += `<option value="${p.id}"${p.id === cur ? ' selected' : ''}>${esc(p.name)} (${elo})</option>`;
      });
    });
  }

  function renderQuickInputs() {
    const fmt = document.querySelector('#fmtToggle .tgl-btn.on').dataset.f;
    const isDbl = document.querySelector('#typeToggle .tgl-btn.on').dataset.t === 'doubles';
    const cont = document.getElementById(isDbl ? 'dQuickWrap' : 'sQuickWrap');
    if (!cont) return;

    const labelA = isDbl ? 'Team A' : (getP(document.getElementById('sPA')?.value)?.name || 'Player A');
    const labelB = isDbl ? 'Team B' : (getP(document.getElementById('sPB')?.value)?.name || 'Player B');

    let opts = [];
    if (fmt === 'single') {
      opts = [
        { sa: 1, sb: 0, txt: `${esc(labelA)} Won`, sub: '1–0' },
        { sa: 0, sb: 1, txt: `${esc(labelB)} Won`, sub: '0–1' },
      ];
    } else if (fmt === 'bo3') {
      opts = [
        { sa: 2, sb: 0, txt: `${esc(labelA)} 2–0`, sub: 'Sweep' },
        { sa: 2, sb: 1, txt: `${esc(labelA)} 2–1`, sub: 'Decider' },
        { sa: 1, sb: 2, txt: `${esc(labelB)} 2–1`, sub: 'Decider' },
        { sa: 0, sb: 2, txt: `${esc(labelB)} 2–0`, sub: 'Sweep' },
      ];
    } else {
      opts = [
        { sa: 3, sb: 0, txt: `${esc(labelA)} 3–0`, sub: 'Sweep' },
        { sa: 3, sb: 1, txt: `${esc(labelA)} 3–1`, sub: '4 games' },
        { sa: 3, sb: 2, txt: `${esc(labelA)} 3–2`, sub: '5-game thriller' },
        { sa: 2, sb: 3, txt: `${esc(labelB)} 3–2`, sub: '5-game thriller' },
        { sa: 1, sb: 3, txt: `${esc(labelB)} 3–1`, sub: '4 games' },
        { sa: 0, sb: 3, txt: `${esc(labelB)} 3–0`, sub: 'Sweep' },
      ];
    }

    cont.innerHTML = `<div class="qs-grid">${opts
      .map((o) => {
        const active = quickScoreChoice && quickScoreChoice.sa === o.sa && quickScoreChoice.sb === o.sb;
        return `<button type="button" class="qs-btn${active ? ' on' : ''}" data-qsa="${o.sa}" data-qsb="${o.sb}">${o.txt}<span class="qs-sub">${o.sub}</span></button>`;
      })
      .join('')}</div>`;

    cont.querySelectorAll('.qs-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        quickScoreChoice = { sa: parseInt(btn.dataset.qsa, 10), sb: parseInt(btn.dataset.qsb, 10) };
        renderQuickInputs();
      });
    });
  }

  function renderGameInputs() {
    const entryMode = quickScoreMode ? 'quick' : 'detailed';
    const profile = SquashSports.getProfile(S.data.settings, S.activeSport);
    const isDbl = document.querySelector('#typeToggle .tgl-btn.on').dataset.t === 'doubles';
    const pfx = isDbl ? 'd' : 's';
    const qWrap = document.getElementById(isDbl ? 'dQuickWrap' : 'sQuickWrap');
    const gWrap = document.getElementById(isDbl ? 'dGames' : 'sGames');
    const lbl = document.getElementById(isDbl ? 'dScoreLbl' : 'sScoreLbl');
    const pointsInput = document.getElementById('matchPointsToWin');
    const pointsControl = document.querySelector('.match-points-control');
    const scoreModeButton = document.getElementById('btnToggleScoreMemory');
    const scoreEntryHint = document.getElementById('scoreEntryHint');
    const usesRallyScoring = profile.scoring.kind === 'rally-points';
    if (pointsControl) pointsControl.style.display = usesRallyScoring ? '' : 'none';
    if (pointsInput) pointsInput.disabled = !usesRallyScoring || entryMode !== 'detailed';
    if (scoreModeButton) {
      scoreModeButton.textContent = quickScoreMode ? 'Enter game scores instead' : "I don't remember the exact scores";
      scoreModeButton.setAttribute('aria-pressed', String(quickScoreMode));
    }
    if (scoreEntryHint) {
      scoreEntryHint.textContent = quickScoreMode
        ? 'Record the match result without entering game-by-game scores.'
        : 'Enter the score for each game. Need a quicker option? You can record just who won.';
    }

    if (entryMode === 'quick') {
      if (lbl) lbl.textContent = 'Match result (game scores not recorded)';
      qWrap.style.display = '';
      gWrap.style.display = 'none';
      renderQuickInputs();
      return;
    }

    const selectedPoints = Number(pointsInput?.value);
    const scoring = profile.scoring.kind === 'rally-points' && Number.isInteger(selectedPoints)
      ? { ...profile.scoring, pointsToWin: selectedPoints }
      : profile.scoring;
    qWrap.style.display = 'none';
    gWrap.style.display = '';

    const fmt = document.querySelector('#fmtToggle .tgl-btn.on').dataset.f;
    const max = fmt === 'bo5' ? 5 : fmt === 'bo3' ? 3 : 1;
    let html = '';
    if (profile.scoring.kind === 'sets') {
      if (lbl) lbl.textContent = `${profile.name} set scores (enter tiebreak points for ${profile.scoring.tiebreakAt + 1}–${profile.scoring.tiebreakAt} sets)`;
      for (let i = 1; i <= max; i++) {
        html += `<div class="gbox set-box" id="gbox_${pfx}_${i}">
          <div class="gbox-lbl">Set ${i} — games</div>
          <div class="gscore">
            <input type="number" id="${pfx}_g${i}_a" min="0" placeholder="A" oninput="window._setScore('${pfx}',${i})"/>
            <span class="gsep">–</span>
            <input type="number" id="${pfx}_g${i}_b" min="0" placeholder="B" oninput="window._setScore('${pfx}',${i})"/>
          </div>
          <div id="${pfx}_tbWrap${i}" class="tiebreak-fields" style="display:none">
            <span>Tiebreak points</span>
            <input type="number" id="${pfx}_tb${i}_a" min="0" placeholder="A"/>
            <span>–</span>
            <input type="number" id="${pfx}_tb${i}_b" min="0" placeholder="B"/>
          </div>
          <div class="nil-hint">Enter set score${i === max ? '' : ' if played'}</div>
        </div>`;
      }
    } else {
      if (lbl) lbl.textContent = `Point-by-point scores (${scoring.pointsToWin} to win; win by ${scoring.winBy}${scoring.cap ? `, cap ${scoring.cap}` : ''})`;
      for (let i = 1; i <= max; i++) {
        html += `<div class="gbox" id="gbox_${pfx}_${i}">
          <div class="gbox-lbl">Game ${i}</div>
          <div class="gscore">
            <input type="number" id="${pfx}_g${i}_a" min="0" ${scoring.cap ? `max="${scoring.cap}"` : ''} placeholder="A" oninput="window._sc('${pfx}',${i})"/>
            <span class="gsep">–</span>
            <input type="number" id="${pfx}_g${i}_b" min="0" ${scoring.cap ? `max="${scoring.cap}"` : ''} placeholder="B" oninput="window._sc('${pfx}',${i})"/>
          </div>
          ${profile.bonuses.sevenNil ? '<div class="nil-hint">💀 7-Nil!</div>' : ''}
        </div>`;
      }
    }
    gWrap.innerHTML = html;
  }

  window._setScore = function (pfx, i) {
    const a = parseInt(document.getElementById(`${pfx}_g${i}_a`)?.value, 10);
    const b = parseInt(document.getElementById(`${pfx}_g${i}_b`)?.value, 10);
    const wrap = document.getElementById(`${pfx}_tbWrap${i}`);
    if (!wrap) return;
    const scoring = SquashSports.getProfile(S.data.settings, S.activeSport).scoring;
    const show = Math.max(a, b) === scoring.tiebreakAt + 1 && Math.min(a, b) === scoring.tiebreakAt;
    wrap.style.display = show ? 'flex' : 'none';
    if (!show) {
      document.getElementById(`${pfx}_tb${i}_a`).value = '';
      document.getElementById(`${pfx}_tb${i}_b`).value = '';
    }
  };

  window._sc = function (pfx, i) {
    const a = parseInt(document.getElementById(`${pfx}_g${i}_a`)?.value);
    const b = parseInt(document.getElementById(`${pfx}_g${i}_b`)?.value);
    const box = document.getElementById(`gbox_${pfx}_${i}`); if (!box) return;
    box.classList.remove('valid', 'nil-win');
    const profile = SquashSports.getProfile(S.data.settings, S.activeSport);
    const selectedPoints = Number(document.getElementById('matchPointsToWin')?.value);
    const scoring = profile.scoring.kind === 'rally-points' && Number.isInteger(selectedPoints)
      ? { ...profile.scoring, pointsToWin: selectedPoints }
      : profile.scoring;
    if (SquashSports.isWinningRallyGame(a, b, scoring)) {
      if (profile.bonuses.sevenNil && ((a === 7 && b === 0) || (b === 7 && a === 0))) box.classList.add('nil-win');
      else box.classList.add('valid');
    }
  };

  function renderPlayers() {
    renderClubInsights();
    renderPendingBanners();
    const grid = document.getElementById('playerGrid'), empty = document.getElementById('emptyPlayers');
    const confidenceLegend = document.getElementById('confidenceLegend');
    confidenceLegend.style.display = S.data.players.length ? '' : 'none';
    if (!S.data.players.length) { grid.innerHTML = ''; empty.style.display = 'block'; return; }
    empty.style.display = 'none';
    grid.innerHTML = S.data.players
      .map((p) => {
        const stats = getPlayerStats(p);
        const wr = stats.matches_played > 0 ? Math.round((stats.wins / stats.matches_played) * 100) : 0;
        const wrC = wr >= 60 ? 'wr-hi' : wr >= 40 ? 'wr-md' : 'wr-lo';
        const strS = calcStreak(p.id, 'singles'), strD = calcStreak(p.id, 'doubles');
        const mkStr = (n, lbl) => (n >= 2 ? `<span class="streak-hot">🔥 ${lbl}: ${n}</span>` : n === 1 ? `<span style="color:var(--text-3)">${lbl}: 1 win</span>` : '');
        const strParts = [mkStr(strS, 'S'), mkStr(strD, 'D')].filter(Boolean);
        const strHtml = strParts.length ? strParts.join(' &nbsp; ') : '<span style="color:var(--text-3)">No active streak</span>';
        const form = getRecentForm(p.id, 5);
        const formHtml = form.length ? `<div class="form-row"><span style="font-size:.62rem;color:var(--text-3);margin-right:2px">Form:</span>${form.map((r) => `<span class="fpip f${r}">${r}</span>`).join('')}</div>` : '';
        const delBtn = S.viewMode ? '' : `<button class="pc-del" onclick="event.stopPropagation();window._delPlayer('${p.id}')" title="Remove">×</button>`;
        const eloS = getPElo(p, 'singles'), eloD = getPElo(p, 'doubles');
        const sChange = eloS >= 1000 ? '+' : '', dChange = eloD >= 1000 ? '+' : '';
        return `<div class="pc" onclick="window._openProfile('${p.id}')">
          <div class="pc-hdr"><div class="pc-name">${nameLink(p.id, p.name)}</div>${delBtn}</div>
          <div class="dual-elo">
            <div class="elo-pill"><div class="elo-pill-v" style="color:var(--court-mid)">${eloS}</div><div class="elo-pill-l">Singles (${sChange}${eloS - 1000}) ${confidenceBadge(p, 'singles')}</div></div>
            <div class="elo-pill"><div class="elo-pill-v" style="color:var(--blue)">${eloD}</div><div class="elo-pill-l">Doubles (${dChange}${eloD - 1000}) ${confidenceBadge(p, 'doubles')}</div></div>
          </div>
          <div class="pc-stats">
            <div class="pc-stat"><div class="pc-sv">${stats.matches_played}</div><div class="pc-sl">Total</div></div>
            <div class="pc-stat"><div class="pc-sv" style="color:#16a34a">${stats.wins}</div><div class="pc-sl">Wins</div></div>
            <div class="pc-stat"><div class="pc-sv" style="color:var(--danger)">${stats.losses}</div><div class="pc-sl">Losses</div></div>
          </div>
          <div class="wbar"><div class="wbar-f" style="width:${wr}%"></div></div>
          <div class="wbar-meta"><span>Win Rate</span><span class="${wrC}">${wr}%</span></div>
          ${formHtml}
          <div class="streak-line" style="margin-top:8px">${strHtml}</div>
        </div>`;
      })
      .join('');
  }

  function renderLeaderboard() {
    const lbType = document.querySelector('#lbTypeToggle .tgl-btn.on')?.dataset.lt || 'singles';
    const isDbl = lbType === 'doubles';
    const type = isDbl ? 'doubles' : 'singles';
    const tbody = document.getElementById('lbBody'), empty = document.getElementById('emptyLb'), wrap = document.getElementById('lbWrap');
    const eloHdr = document.getElementById('lbEloHdr'), otherHdr = document.getElementById('lbOtherHdr');
    if (eloHdr) eloHdr.textContent = isDbl ? 'Doubles ELO' : 'Singles ELO';
    if (otherHdr) otherHdr.style.display = 'none';
    if (!S.data.players.length) { tbody.innerHTML = ''; empty.style.display = 'block'; wrap.style.display = 'none'; return; }
    empty.style.display = 'none'; wrap.style.display = 'block';

    const sorted = [...S.data.players].sort((a, b) => getPElo(b, type) - getPElo(a, type));
    tbody.innerHTML = sorted
      .map((p, i) => {
        const r = i + 1, rc = r === 1 ? 'r1' : r === 2 ? 'r2' : r === 3 ? 'r3' : '';
        const medal = r === 1 ? ' 🥇' : r === 2 ? ' 🥈' : r === 3 ? ' 🥉' : '';
        const elo = getPElo(p, type);
        const stats = ELO.getTypeStats(p, type, S.activeSport);
        const mp = stats.played, w = stats.wins, l = stats.losses;
        const wr = mp > 0 ? Math.round((w / mp) * 100) : 0;
        const wrC = wr >= 60 ? 'wr-hi' : wr >= 40 ? 'wr-md' : 'wr-lo';
        const strS = calcStreak(p.id, 'singles'), strD = calcStreak(p.id, 'doubles');
        const streakCell = () => {
          if (strS >= 2 && strD >= 2) return `🔥 S:${strS} D:${strD}`;
          if (strS >= 2) return `🔥 S:${strS}`;
          if (strD >= 2) return `🔥 D:${strD}`;
          if (strS === 1) return 'S:1';
          if (strD === 1) return 'D:1';
          return '—';
        };
        const confidence = confidenceBadge(p, type);
        return `<tr>
          <td class="rank-c ${rc}">${r}${medal}</td>
          <td style="font-weight:700">${nameLink(p.id, p.name)}${confidence}</td>
          <td class="elo-c">${elo}</td>
          <td>${mp}</td>
          <td><span class="w-c">${w}</span> — <span class="l-c">${l}</span></td>
          <td class="${wrC}">${wr}%</td>
          <td style="font-size:.8rem;font-weight:700;color:${Math.max(strS, strD) >= 2 ? '#e03d2b' : 'var(--text-3)'}">${streakCell()}</td>
        </tr>`;
      })
      .join('');
  }

  function renderClubInsights() {
    const el = document.getElementById('clubInsights');
    if (!el) return;
    const matches = confirmedMatches();
    const players = S.data.players;
    if (!matches.length) {
      el.innerHTML = players.length
        ? '<div class="insight-grid"><div class="insight-card"><div class="insight-title">Club insights</div><div class="insight-value">Ready when you are</div><div class="insight-detail">Record confirmed matches to see activity, rating trends, and close rivalries.</div></div></div>'
        : '';
      return;
    }

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    const recentCount = matches.filter((m) => new Date(`${m.date}T00:00:00`) >= cutoff).length;
    const lastFiveByPlayer = new Map(players.map((p) => [p.id, []]));
    const lastPlayed = new Map();
    const rivalries = new Map();
    for (const match of matches) {
      for (const pid of [...match.team_a, ...match.team_b]) {
        lastPlayed.set(pid, match.date);
        const history = lastFiveByPlayer.get(pid);
        if (history) history.push(match.elo_changes?.[pid] || 0);
      }
      for (const a of match.team_a) {
        for (const b of match.team_b) {
          const [first, second] = [a, b].sort();
          const key = `${first}|${second}`;
          const record = rivalries.get(key) || { a: first, b: second, wins: 0, losses: 0 };
          const firstWon = match.winner === (match.team_a.includes(first) ? 'a' : 'b');
          if (firstWon) record.wins++;
          else record.losses++;
          rivalries.set(key, record);
        }
      }
    }
    const movers = players
      .map((p) => {
        const changes = lastFiveByPlayer.get(p.id) || [];
        const recent = changes.slice(-5);
        return { player: p, count: recent.length, change: recent.reduce((sum, value) => sum + value, 0) };
      })
      .filter((entry) => entry.count >= 2)
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    const rivalry = [...rivalries.values()]
      .filter((pair) => pair.wins + pair.losses >= 3)
      .sort((a, b) => Math.abs(a.wins - a.losses) - Math.abs(b.wins - b.losses) || b.wins + b.losses - a.wins - a.losses)[0];
    const now = new Date();
    const inactive = players
      .map((p) => ({ player: p, date: lastPlayed.get(p.id) }))
      .filter((entry) => entry.date)
      .map((entry) => ({ ...entry, days: Math.floor((now - new Date(`${entry.date}T00:00:00`)) / 86400000) }))
      .filter((entry) => entry.days >= 14)
      .sort((a, b) => b.days - a.days)
      .slice(0, 2);

    const moveCard = movers.length
      ? `<div class="insight-card"><div class="insight-title">Recent rating movement</div><div class="insight-value">${nameLink(movers[0].player.id, movers[0].player.name)} ${movers[0].change > 0 ? '+' : ''}${movers[0].change} ELO</div><div class="insight-detail">Across their last ${movers[0].count} ${S.activeSport} matches. A useful player to check in with.</div></div>`
      : '<div class="insight-card"><div class="insight-title">Rating movement</div><div class="insight-value">Building a trend</div><div class="insight-detail">More confirmed matches will reveal recent form.</div></div>';
    const rivalryCard = rivalry
      ? `<div class="insight-card"><div class="insight-title">Closest rivalry</div><div class="insight-value">${nameLink(rivalry.a, getP(rivalry.a)?.name)} vs ${nameLink(rivalry.b, getP(rivalry.b)?.name)}</div><div class="insight-detail">${rivalry.wins}–${rivalry.losses} in ${rivalry.wins + rivalry.losses} meetings. Consider scheduling a rematch.</div></div>`
      : '<div class="insight-card"><div class="insight-title">Rivalries</div><div class="insight-value">No close rivalry yet</div><div class="insight-detail">Three meetings are needed before a rivalry appears here.</div></div>';
    const idleText = inactive.length
      ? inactive.map((entry) => `${nameLink(entry.player.id, entry.player.name)} (${entry.days}d)`).join(' · ')
      : 'Everyone with match history played within the last two weeks.';

    el.innerHTML = `<div class="insight-grid">
      <div class="insight-card"><div class="insight-title">Club activity · 30 days</div><div class="insight-value">${recentCount} match${recentCount === 1 ? '' : 'es'}</div><div class="insight-detail">${recentCount ? 'Keep the momentum going—invite players who have been away.' : 'No matches this month yet. Set up a session to restart the ladder.'}</div></div>
      ${moveCard}${rivalryCard}
      <div class="insight-card"><div class="insight-title">Players to invite back</div><div class="insight-value">${inactive.length ? idleText : 'No one is overdue'}</div><div class="insight-detail">${inactive.length ? 'No confirmed match in 14+ days.' : 'Players with match history are active.'}</div></div>
    </div>`;
  }

  function renderHistory() {
    const tbody = document.getElementById('histBody'), empty = document.getElementById('emptyHist');
    const wrap = document.getElementById('histWrap'), cntEl = document.getElementById('histCount');
    const actCol = document.getElementById('histActCol');
    const matches = activeMatches();
    if (S.viewMode) actCol.style.display = 'none'; else { actCol.style.display = ''; actCol.textContent = ''; }
    if (!matches.length) { tbody.innerHTML = ''; empty.style.display = 'block'; wrap.style.display = 'none'; cntEl.textContent = 'No matches recorded yet for this sport.'; return; }
    empty.style.display = 'none'; wrap.style.display = 'block';
    const confCnt = confirmedMatches().length;
    const pendCnt = pendingMatches().length;
    cntEl.textContent = `${confCnt} confirmed match${confCnt !== 1 ? 'es' : ''}${pendCnt ? ` · ${pendCnt} pending confirmation` : ''} (tap an ELO change or Calc to see its calculation).`;

    tbody.innerHTML = [...matches]
      .reverse()
      .map((m) => {
        const tB = m.type === 'doubles' ? '<span class="badge b-dbl">Doubles</span>' : '<span class="badge b-sgl">Singles</span>';
        const fB = m.format === 'bo5' ? '<span class="badge b-bo5">BO5</span>' : m.format === 'bo3' ? '<span class="badge b-bo3">BO3</span>' : '<span class="badge b-s1">1G</span>';
        const tA = m.team_a.map((id) => getP(id)?.name || '?').join(' & '), tBn = m.team_b.map((id) => getP(id)?.name || '?').join(' & ');
        const winner = m.winner === 'a' ? tA : tBn;
        const pendBadge = m.status === 'pending' ? ' <span class="badge b-pend">⏳ Pending</span>' : '';
        const res = `<div style="font-weight:800;font-size:.82rem">🏆 ${esc(winner)}${pendBadge}</div><div style="font-size:.7rem;color:var(--text-3);margin-top:1px">${esc(tA)} vs ${esc(tBn)}</div>`;
        const gS = (m.games || []).length
          ? m.games
              .map((g) => {
                const nil = SquashSports.getProfile(S.data.settings, S.activeSport).bonuses.sevenNil &&
                  ((g.a === 7 && g.b === 0) || (g.b === 7 && g.a === 0));
                const tieBreak = Number.isInteger(g.tiebreak_a) ? ` (${g.tiebreak_a}-${g.tiebreak_b})` : '';
                return `<span style="font-family:var(--mono);font-size:.78rem;${nil ? 'color:var(--danger);font-weight:800;' : ''}">${g.a}-${g.b}${tieBreak}</span>`;
              })
              .join(' <span style="color:var(--text-3)">·</span> ')
          : `<span style="font-family:var(--mono);font-size:.78rem">${m.score_a}–${m.score_b} sets</span>`;
        const getPts = m.total_pts || (() => { let a = 0, b = 0; (m.games || []).forEach((g) => { a += g.a; b += g.b; }); return { a, b }; })();
        const wPts = m.winner === 'a' ? getPts.a : getPts.b, lPts = m.winner === 'a' ? getPts.b : getPts.a;
        const pdb = m.point_diff_bonus ?? ELO.ptDiffBonus(wPts, lPts);
        const ptsCell = (m.games || []).length
          ? `<div class="pts-disp"><span class="pts-num">${wPts}–${lPts}</span>${pdb > 0 ? `<div class="pts-diff">+${pdb} diff</div>` : ''}</div>`
          : '<span style="color:var(--txt3);font-size:.72rem">Quick</span>';

        const eloC = Object.entries(m.elo_changes || {})
          .map(([pid, ch]) => {
            const nm = getP(pid)?.name || '?';
            return `<span class="${ch > 0 ? 'elo-pos' : 'elo-neg'}" style="font-size:.78rem" onclick="window._showEloBreakdown('${m.id}','${pid}')" title="Tap for ELO formula breakdown">${esc(nm)}: ${ch > 0 ? '+' : ''}${ch}</span>`;
          })
          .join('<br>');

        const tags = []; const seen = new Set();
        for (const [, b] of Object.entries(m.bonuses || {})) {
          if (b.underdog && !seen.has('ud')) { tags.push('<span class="badge b-ud">🐶 Underdog</span>'); seen.add('ud'); }
          if (b.streak > 0 && !seen.has('s' + b.streak)) { tags.push(`<span class="badge b-str">🔥 ×${b.streak}</span>`); seen.add('s' + b.streak); }
          if (b.seven_nil > 0 && !seen.has('n' + b.seven_nil)) { tags.push(`<span class="badge b-nil">💀 7-Nil ×${b.seven_nil}</span>`); seen.add('n' + b.seven_nil); }
          if (b.sweep > 0 && !seen.has('sweep')) { tags.push(`<span class="badge b-bo3">⚡ Sweep +${b.sweep}</span>`); seen.add('sweep'); }
        }
        if (pdb > 0) tags.push(`<span class="badge b-pd">📊+${pdb}</span>`);

        const acts = S.viewMode
          ? `<div class="row match-actions" style="gap:4px;flex-wrap:nowrap;"><button class="btn btn-ghost btn-xs" onclick="window._shareMatchCard('${m.id}')" title="Share or download a match recap image">Card</button></div>`
          : `<div class="row match-actions" style="gap:4px;flex-wrap:nowrap;">
              <button class="btn btn-ghost btn-xs" onclick="window._showMatchBreakdown('${m.id}')" title="Show ELO calculation for every player">Calc</button>
              ${m.tournament_id ? '' : `<button class="btn btn-o btn-xs" onclick="window._editMatch('${m.id}')" title="Edit match and recalculate later ratings">Edit</button>`}
              ${m.status === 'pending' ? `<button class="btn btn-p btn-xs" onclick="window._confirmMatch('${m.id}')">✓</button>` : ''}
              <button class="btn btn-ghost btn-xs" onclick="window._shareMatchCard('${m.id}')" title="Share or download a match recap image">Card</button>
              <button class="btn btn-wa btn-xs" onclick="window._waShareMatch('${m.id}')" title="Share on WhatsApp">💬</button>
              <button class="btn btn-danger btn-xs" onclick="window._delMatch('${m.id}')">Del</button>
            </div>`;
        return `<tr><td style="white-space:nowrap;font-size:.8rem">${m.date}</td><td>${tB}</td><td>${fB}</td><td>${res}</td><td style="white-space:nowrap">${gS}</td><td>${ptsCell}</td><td>${eloC}</td><td>${tags.join(' ') || '<span style="color:var(--text-3);font-size:.72rem">—</span>'}</td><td>${acts}</td></tr>`;
      })
      .join('');
  }

  /* ═══════════════════════════════════════
     BALANCED DOUBLES MATCHUP GENERATOR UI
  ═══════════════════════════════════════ */
  function loadMuWaitlist() {
    const key = `tacticore_match_waitlist_${S.slug}_${S.activeSport}`;
    if (key === muWaitlistStorageKey) return;
    muWaitlistStorageKey = key;
    try {
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      muWaitlist = Array.isArray(saved) ? saved.filter((id) => getP(id)) : [];
    } catch (error) {
      muWaitlist = [];
      console.warn('Could not read the local doubles waitlist:', error);
      toast('⚠️ The saved waitlist could not be read; starting with an empty list.');
    }
  }

  function saveMuWaitlist() {
    try {
      localStorage.setItem(muWaitlistStorageKey, JSON.stringify(muWaitlist));
    } catch (error) {
      console.error('Could not save the local doubles waitlist:', error);
      toast('⚠️ Could not save the waitlist on this device.');
    }
  }

  function renderMuWaitlist() {
    const el = document.getElementById('muWaitlist');
    if (!el) return;
    const valid = muWaitlist.filter((id) => getP(id));
    if (valid.length !== muWaitlist.length) {
      muWaitlist = valid;
      saveMuWaitlist();
    }
    el.innerHTML = muWaitlist.length
      ? `<div class="slabel">Playing order / waitlist · ${muWaitlist.length}</div><div class="mu-waitlist">${muWaitlist.map((id, index) => `<span class="mu-wait-item"><b>${index + 1}.</b> ${esc(getP(id)?.name || '?')}<button type="button" data-mu-up="${esc(id)}" aria-label="Move up" ${index === 0 ? 'disabled' : ''}>↑</button><button type="button" data-mu-down="${esc(id)}" aria-label="Move down" ${index === muWaitlist.length - 1 ? 'disabled' : ''}>↓</button><button type="button" data-mu-remove="${esc(id)}" aria-label="Remove from waitlist">×</button></span>`).join('')}</div>`
      : '<p style="font-size:.72rem;color:var(--txt3);margin:4px 0 10px">No one is queued yet.</p>';
    el.querySelectorAll('[data-mu-remove]').forEach((button) => button.addEventListener('click', () => {
      muWaitlist = muWaitlist.filter((id) => id !== button.dataset.muRemove);
      saveMuWaitlist();
      lastMuSuggestions = [];
      document.getElementById('muResults').innerHTML = '';
      renderMuWaitlist();
    }));
    el.querySelectorAll('[data-mu-up],[data-mu-down]').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset.muUp || button.dataset.muDown;
      const index = muWaitlist.indexOf(id);
      const next = index + (button.dataset.muUp ? -1 : 1);
      if (index < 0 || next < 0 || next >= muWaitlist.length) return;
      [muWaitlist[index], muWaitlist[next]] = [muWaitlist[next], muWaitlist[index]];
      saveMuWaitlist();
      lastMuSuggestions = [];
      document.getElementById('muResults').innerHTML = '';
      renderMuWaitlist();
    }));
  }

  function rotateMuWaitlist(match) {
    loadMuWaitlist();
    if (match.type !== 'doubles') return;
    lastMuSuggestions = [];
    if (!muWaitlist.length) return;
    const played = [...match.team_a, ...match.team_b].filter((id) => muWaitlist.includes(id));
    if (!played.length) return;
    muWaitlist = muWaitlist.filter((id) => !played.includes(id)).concat(played);
    saveMuWaitlist();
  }

  function renderMatchupsPage() {
    const poolEl = document.getElementById('muPlayerPool');
    const resEl = document.getElementById('muResults');
    if (!poolEl) return;
    loadMuWaitlist();
    renderMuWaitlist();

    if (S.data.players.length < 3) {
      poolEl.innerHTML = '';
      resEl.innerHTML = '<div class="empty"><div class="empty-ico">⚖️</div><p class="empty-txt">Add at least 3 players on Home to generate balanced doubles matchups.</p></div>';
      return;
    }

    // Prune deleted players
    selectedMuPlayers = new Set([...selectedMuPlayers].filter((id) => getP(id)));

    poolEl.innerHTML = S.data.players
      .map((p) => {
        const on = selectedMuPlayers.has(p.id);
        return `<button type="button" class="mu-chip${on ? ' on' : ''}" data-mu-pid="${esc(p.id)}">${esc(p.name)} (${getPElo(p, 'doubles')})${muWaitlist.includes(p.id) ? ' · queued' : ''}</button>`;
      })
      .join('');

    poolEl.querySelectorAll('.mu-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.muPid;
        if (selectedMuPlayers.has(id)) selectedMuPlayers.delete(id);
        else selectedMuPlayers.add(id);
        lastMuSuggestions = [];
        renderMatchupsPage();
      });
    });

    if (lastMuSuggestions.length) {
      renderMuSuggestions(lastMuSuggestions);
    } else resEl.innerHTML = '';
  }

  function renderMuSuggestions(suggestions) {
    const resEl = document.getElementById('muResults');
    if (!suggestions.length) {
      resEl.innerHTML = '<p style="color:var(--danger);font-size:.82rem;">Select or queue at least 3 players.</p>';
      return;
    }
    resEl.innerHTML = suggestions
      .map((sug, idx) => {
        const isBest = idx === 0;
        const courtsHtml = sug.courts
          .map((c) => {
            const teamA = c.teamA, teamB = c.teamB;
            const a1 = teamA[0], a2 = teamA[1], b1 = teamB[0], b2 = teamB[1];
            const canRecord = teamA.length === 2 && teamB.length === 2;
            return `<div style="margin-bottom:8px;">
              <div style="font-size:.7rem;font-weight:800;color:var(--txt3);text-transform:uppercase">Court ${c.court} · ELO Δ ${c.diff} · Odds ${c.winProbA}% vs ${c.winProbB}%</div>
              <div class="mu-teams">
                <div class="mu-team">${teamA.map((p) => esc(p.name)).join(' &amp; ')}<div class="mu-elo">Avg ${c.avgA}</div></div>
                <span style="font-weight:900;font-size:.78rem;color:var(--txt3)">VS</span>
                <div class="mu-team">${teamB.map((p) => esc(p.name)).join(' &amp; ')}<div class="mu-elo">Avg ${c.avgB}</div></div>
              </div>
              ${canRecord ? `<button type="button" class="btn btn-o btn-xs" onclick="window._useMatchupInRecord('${a1.id}','${a2.id}','${b1.id}','${b2.id}')">🎾 Use Court ${c.court} in Record →</button>` : '<span class="badge b-dbl">2-vs-1</span>'}
            </div>`;
          })
          .join('');
        const sitHtml = sug.sittingOut?.length
          ? `<div style="font-size:.74rem;color:var(--txt2);margin-top:4px;">🪑 Resting: ${sug.sittingOut.map((p) => esc(p.name)).join(', ')}</div>`
          : '';
        const repeatHtml = sug.pairRepeats
          ? `<div style="font-size:.68rem;color:var(--txt3);margin-top:4px;">${sug.pairRepeats} recent pairing repeat${sug.pairRepeats === 1 ? '' : 's'} · ${sug.teammateRepeats || 0} teammate, ${sug.opponentRepeats || 0} opponent</div>`
          : '<div style="font-size:.68rem;color:#15803d;margin-top:4px;">No recent pairing repeats</div>';
        return `<div class="mu-card${isBest ? ' best' : ''}">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
            <span style="font-weight:800;font-size:.86rem">${isBest ? '✨ Best Waitlist Turn' : `Option ${idx + 1}`}</span>
            <button type="button" class="btn btn-wa btn-xs" onclick="window._waShareMatchup(${idx})">💬 Share on WhatsApp</button>
            ${S.viewMode ? '' : `<button type="button" class="btn btn-o btn-xs" onclick="window._useMatchupInTournament(${idx})">🏆 Add teams to doubles tournament</button>`}
          </div>
          ${courtsHtml}
          ${sitHtml}
          ${repeatHtml}
        </div>`;
      })
      .join('');
  }

  window._useMatchupInRecord = function (a1, a2, b1, b2) {
    activePlaySec = 'record';
    renderPlay();
    document.querySelectorAll('#typeToggle .tgl-btn').forEach((b) => b.classList.toggle('on', b.dataset.t === 'doubles'));
    document.getElementById('singlesForm').style.display = 'none';
    document.getElementById('doublesForm').style.display = 'block';
    fillSelects('doubles');
    document.getElementById('dA1').value = a1;
    document.getElementById('dA2').value = a2;
    document.getElementById('dB1').value = b1;
    document.getElementById('dB2').value = b2;
    renderGameInputs();
    toast('🎾 Doubles teams pre-filled!');
  };

  window._waShareMatchup = async function (idx) {
    const sug = lastMuSuggestions[idx];
    if (!sug) return;
    try {
      const url = await buildGroupShareUrl('view');
      WA.shareMatchups(S.slug, S.name, sug, url);
    } catch (error) {
      toast('⚠️ Could not generate a view-only share link: ' + error.message);
    }
  };

  window._useMatchupInTournament = function (idx) {
    const suggestion = lastMuSuggestions[idx];
    if (!suggestion || S.viewMode) return;
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    const state = S.tCreateState;
    state.type = 'doubles';
    const teams = suggestion.courts.flatMap((court) => [court.teamA, court.teamB].map((team) => team.map((player) => player.id)));
    const resting = suggestion.sittingOut.map((player) => player.id)
      .sort((a, b) => getPElo(getP(a), 'doubles') - getPElo(getP(b), 'doubles'));
    for (let index = 0; index < resting.length; index += 2) {
      teams.push(resting.slice(index, index + 2));
    }
    const used = new Set(state.teams.flatMap((team) => [team.p1, team.p2].filter(Boolean)));
    let added = 0;
    for (const team of teams) {
      if (!team.length || team.some((id) => used.has(id))) continue;
      state.teams.push({ p1: team[0], p2: team[1] || null });
      team.forEach((id) => used.add(id));
      added++;
    }
    if (!added) {
      toast('⚠️ Those players are already assigned to tournament entries.');
      return;
    }
    document.querySelectorAll('#tTypeToggle .tgl-btn').forEach((button) => {
      button.classList.toggle('on', button.dataset.tt === 'doubles');
    });
    document.getElementById('tSinglesPicker').style.display = 'none';
    document.getElementById('tDoublesPicker').style.display = '';
    activePlaySec = 'tournaments';
    switchPage('play');
    toast(`✅ Added ${added} matchup entr${added === 1 ? 'y' : 'ies'} to doubles tournament setup.`);
  };

  /* ═══════════════════════════════════════
     H2H & TEAMS
  ═══════════════════════════════════════ */
  function renderH2H(type) {
    const wrap = document.getElementById('h2hWrap');
    const ps = S.data.players;
    if (ps.length < 2) { wrap.innerHTML = '<p style="color:var(--text-3);padding:10px 0">Need at least 2 players for head-to-head records.</p>'; return; }
    const h = computeH2H(type);
    let html = '<div class="h2h-outer"><table class="h2h-t"><thead><tr><th class="h2h-corner">↓ vs →</th>';
    for (const p of ps) html += `<th>${esc(p.name)}</th>`;
    html += '</tr></thead><tbody>';
    for (const a of ps) {
      html += `<tr><td class="h2h-row-lbl">${esc(a.name)}</td>`;
      for (const b of ps) {
        if (a.id === b.id) { html += '<td class="cs">—</td>'; continue; }
        const rec = h[a.id]?.[b.id] ?? { w: 0, l: 0 };
        if (!rec.w && !rec.l) { html += '<td class="cn">—</td>'; continue; }
        const cls = rec.w > rec.l ? 'cw' : rec.w < rec.l ? 'cl' : 'ce';
        const pct = Math.round((rec.w / (rec.w + rec.l)) * 100);
        html += `<td class="${cls}" title="${rec.w} wins, ${rec.l} losses (${pct}%)">${rec.w}–${rec.l}<div style="font-size:.62rem;opacity:.7">${pct}%</div></td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';
    wrap.innerHTML = html;
  }

  function renderTeams() {
    const wrap = document.getElementById('pshipsWrap');
    const pairs = computePartnerships();
    if (!pairs.length) { wrap.innerHTML = '<p style="color:var(--text-3);padding:10px 0">No doubles matches recorded yet.</p>'; }
    else {
      let html = '<div class="tbl-wrap"><table><thead><tr><th>Partnership</th><th>Matches</th><th>W — L</th><th>Win %</th><th>Best Streak</th><th>Combined Doubles ELO</th></tr></thead><tbody>';
      for (const pr of pairs) {
        const [p1, p2] = pr.pids.map((id) => getP(id)); if (!p1 || !p2) continue;
        const wr = pr.mp > 0 ? Math.round((pr.w / pr.mp) * 100) : 0;
        const wrC = wr >= 60 ? 'wr-hi' : wr >= 40 ? 'wr-md' : 'wr-lo';
        const combElo = getPElo(p1, 'doubles') + getPElo(p2, 'doubles');
        html += `<tr>
          <td><span style="font-weight:800">${esc(p1.name)}</span> <span style="color:var(--text-3)">&amp;</span> <span style="font-weight:800">${esc(p2.name)}</span></td>
          <td>${pr.mp}</td>
          <td><span class="w-c">${pr.w}</span> — <span class="l-c">${pr.l}</span></td>
          <td class="${wrC}">${wr}%</td>
          <td>${pr.maxStreak > 0 ? `🔥 ${pr.maxStreak}` : '—'}</td>
          <td class="pship-combined">${combElo}</td>
        </tr>`;
      }
      html += '</tbody></table></div>';
      wrap.innerHTML = html;
    }

    const baWrap = document.getElementById('bestAgainstWrap');
    if (!pairs.length) { baWrap.innerHTML = '<p style="color:var(--text-3)">No doubles data yet.</p>'; return; }
    const oppRecords = {};
    for (const m of confirmedMatches()) {
      if (m.type !== 'doubles') continue;
      const wT = m.winner === 'a' ? m.team_a : m.team_b, lT = m.winner === 'a' ? m.team_b : m.team_a;
      for (const lp of lT) {
        if (!oppRecords[lp]) oppRecords[lp] = {};
        const key = [...wT].sort().join(':');
        if (!oppRecords[lp][key]) oppRecords[lp][key] = { pids: [...wT], w: 0, l: 0 };
        oppRecords[lp][key].l++;
      }
      for (const wp of wT) {
        if (!oppRecords[wp]) oppRecords[wp] = {};
        const key = [...lT].sort().join(':');
        if (!oppRecords[wp][key]) oppRecords[wp][key] = { pids: [...lT], w: 0, l: 0 };
        oppRecords[wp][key].w++;
      }
    }
    let baHtml = '<div class="tbl-wrap"><table><thead><tr><th>Player</th><th>Toughest Doubles Opponent</th><th>Most Losses Against</th></tr></thead><tbody>';
    for (const p of S.data.players) {
      const recs = oppRecords[p.id];
      if (!recs || !Object.keys(recs).length) { baHtml += `<tr><td style="font-weight:700">${nameLink(p.id, p.name)}</td><td colspan="2" style="color:var(--text-3)">No doubles data</td></tr>`; continue; }
      const byLosses = Object.values(recs).filter((r) => r.l > 0).sort((a, b) => b.l - a.l);
      const worst = byLosses[0];
      const worstNames = worst ? worst.pids.map((id) => getP(id)?.name || '?').join(' & ') : '—';
      baHtml += `<tr><td style="font-weight:700">${nameLink(p.id, p.name)}</td><td>${worst ? esc(worstNames) : '—'}</td><td>${worst ? `<span class="l-c">${worst.l} loss${worst.l !== 1 ? 'es' : ''}</span>` : '—'}</td></tr>`;
    }
    baHtml += '</tbody></table></div>';
    baWrap.innerHTML = baHtml;
  }

  /* ═══════════════════════════════════════
     SHARE BAR + SETTINGS & RAZORPAY MODALS
  ═══════════════════════════════════════ */
  function updateSyncBadge() {
    const badge = document.getElementById('syncBadge');
    if (!badge) return;
    if (S.storageSource === 'cloud') {
      badge.textContent = '☁️ Cloud Synced';
      badge.classList.remove('local');
    } else {
      badge.textContent = '💾 Local Mode';
      badge.classList.add('local');
    }
  }

  function updateShare() {
    const bar = document.getElementById('shareBar');
    if (!bar) return;
    if (S.viewMode) {
      bar.innerHTML = '<span style="font-size:.8rem;color:var(--text-3)">👁️ View-only snapshot — edits disabled.</span>';
      return;
    }

    const isCloud = S.storageSource === 'cloud' && DB.isCloudEnabled();
    bar.innerHTML = `<span class="share-lbl">🔗 Share:</span>
      <span class="grp-code-copy">Group code: <strong>${esc(S.slug)}</strong></span>
      <button class="btn btn-warn btn-sm" id="btnViewLink">View Link</button>
      <button class="btn btn-o btn-sm" id="btnEditLink">Edit Link</button>
      <span style="font-size:.69rem;color:var(--text-3)">${isCloud ? 'Short cloud link — live sync for everyone.' : 'Compressed V3 link — connect Supabase in config.js for short cloud links.'}</span>`;

    async function shareLink(mode) {
      const btn = document.getElementById(mode === 'view' ? 'btnViewLink' : 'btnEditLink');
      const orig = btn.textContent;
      btn.disabled = true; btn.textContent = '⏳…';
      try {
        const url = await buildGroupShareUrl(mode);
        if (navigator.share) {
          try {
            await navigator.share({
              title: `${S.name} — Tacticore`,
              text: `${mode === 'view' ? 'View' : 'Join'} ${S.name} on Tacticore`,
              url,
            });
            return;
          } catch (error) {
            if (error.name === 'AbortError') return;
          }
        }
        await copyClip(url);
        toast(`✅ ${mode === 'view' ? 'View-only' : 'Edit'} link copied!`);
      } catch (error) {
        toast('⚠️ Could not share link: ' + error.message);
      } finally {
        btn.disabled = false; btn.textContent = orig;
      }
    }
    document.getElementById('btnViewLink')?.addEventListener('click', () => shareLink('view'));
    document.getElementById('btnEditLink')?.addEventListener('click', () => shareLink('edit'));
  }

  async function openGroupSettingsModal() {
    if (!(await requireAdminPin('open group settings'))) return;
    const st = DB.normalizeSettings(S.data.settings);
    const sportSettings = Object.values(st.sport_profiles).map((profile) => {
      const scoreFields = profile.scoring.kind === 'sets'
        ? `<div class="sport-rule-grid">
            <label>Games to win a set<input type="number" min="1" data-sport-score="${profile.id}:gamesToWin" value="${profile.scoring.gamesToWin}"></label>
            <label>Set win margin<input type="number" min="1" data-sport-score="${profile.id}:setWinBy" value="${profile.scoring.setWinBy}"></label>
            <label>Tiebreak target<input type="number" min="1" data-sport-score="${profile.id}:tiebreakPoints" value="${profile.scoring.tiebreakPoints}"></label>
            <label>Tiebreak win margin<input type="number" min="1" data-sport-score="${profile.id}:tiebreakWinBy" value="${profile.scoring.tiebreakWinBy}"></label>
          </div>`
        : `<div class="sport-rule-grid">
            <label>Points to win a game<input type="number" min="1" data-sport-score="${profile.id}:pointsToWin" value="${profile.scoring.pointsToWin}"></label>
            <label>Win margin<input type="number" min="1" data-sport-score="${profile.id}:winBy" value="${profile.scoring.winBy}"></label>
            <label>Point cap (optional)<input type="number" min="1" data-sport-score="${profile.id}:cap" value="${profile.scoring.cap || ''}"></label>
          </div>`;
      return `<div class="sport-config-card">
        <label class="sport-enable"><input type="checkbox" data-sport-enabled="${profile.id}" ${st.enabled_sports.includes(profile.id) ? 'checked' : ''}> <strong>${esc(profile.name)}</strong></label>
        <details><summary>Scoring &amp; ELO settings</summary>
          <div class="sport-rule-grid">
            <label>Default match format<select data-sport-format="${profile.id}">
              <option value="single" ${profile.defaultFormat === 'single' ? 'selected' : ''}>Single</option>
              <option value="bo3" ${profile.defaultFormat === 'bo3' ? 'selected' : ''}>Best of 3</option>
              <option value="bo5" ${profile.defaultFormat === 'bo5' ? 'selected' : ''}>Best of 5</option>
            </select></label>
            <label>K: single<input type="number" min="1" data-sport-k="${profile.id}:single" value="${profile.kFactors.single}"></label>
            <label>K: best of 3<input type="number" min="1" data-sport-k="${profile.id}:bo3" value="${profile.kFactors.bo3}"></label>
            <label>K: best of 5<input type="number" min="1" data-sport-k="${profile.id}:bo5" value="${profile.kFactors.bo5}"></label>
            ${scoreFields}
          </div>
        </details>
      </div>`;
    }).join('');
    openModal(
      '⚙️ Group Settings & Trust',
      `<div class="col" style="gap:12px;">
        <label style="display:flex;align-items:center;gap:8px;text-transform:none;font-size:.82rem;cursor:pointer;">
          <input type="checkbox" id="setReqConf" ${st.require_confirmation ? 'checked' : ''} style="width:auto">
          <span><strong>Two-Sided Match Confirmation</strong> (logged matches stay pending until confirmed)</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;text-transform:none;font-size:.82rem;cursor:pointer;">
          <input type="checkbox" id="setProv" ${st.provisional_enabled !== false ? 'checked' : ''} style="width:auto">
          <span><strong>Provisional K-Factor</strong> (first 5 matches: faster calibration, protects veterans)</span>
        </label>
        <div class="slabel" style="margin:4px 0">Sports, scoring &amp; ELO</div>
        <p style="font-size:.72rem;color:var(--txt2)">Each sport has its own singles/doubles ratings. Changing these rules recalculates that sport's past ELO.</p>
        ${sportSettings}
        <div class="slabel" style="margin:4px 0">Club / Tournament Fee Collection</div>
        <label style="display:flex;align-items:center;gap:8px;text-transform:none;font-size:.82rem;cursor:pointer;">
          <input type="checkbox" id="setFeeOn" ${st.fee_enabled ? 'checked' : ''} style="width:auto">
          <span><strong>Enable Club / Entry Fees</strong> (Razorpay &amp; UPI)</span>
        </label>
        <div class="fg"><label>Fee Label</label><input type="text" id="setFeeLabel" value="${esc(st.fee_label || 'Club / Tournament Entry')}" maxlength="50"/></div>
        <div class="fg"><label>Amount (INR ₹)</label><input type="number" id="setFeeAmt" min="1" value="${Number(st.fee_amount_inr || 200)}"/></div>
        <div class="fg"><label>Optional Direct UPI ID (0% fee fallback)</label><input type="text" id="setUpiId" placeholder="yourname@okaxis" value="${esc(st.upi_id || '')}"/></div>
        <div class="fg"><label>Change Admin PIN (leave blank to keep current)</label><input type="password" id="setNewPin" placeholder="New PIN" inputmode="numeric"/></div>
        <button class="btn btn-p" id="btnSaveSettings">Save Settings</button>
      </div>`
    );

    document.getElementById('btnSaveSettings')?.addEventListener('click', async () => {
      const enabled_sports = [...document.querySelectorAll('[data-sport-enabled]:checked')].map((checkbox) => checkbox.dataset.sportEnabled);
      if (!enabled_sports.length) {
        alert('Enable at least one sport.');
        return;
      }
      const sport_profiles = { ...st.sport_profiles };
      for (const profile of Object.values(sport_profiles)) {
        const kFactors = {};
        for (const format of ['single', 'bo3', 'bo5']) {
          const value = Number(document.querySelector(`[data-sport-k="${profile.id}:${format}"]`)?.value);
          if (!Number.isInteger(value) || value < 1) {
            alert(`${profile.name}: each K factor must be a positive whole number.`);
            return;
          }
          kFactors[format] = value;
        }
        profile.kFactors = kFactors;
        profile.defaultFormat = document.querySelector(`[data-sport-format="${profile.id}"]`)?.value || profile.defaultFormat;
        if (profile.scoring.kind === 'sets') {
          for (const key of ['gamesToWin', 'setWinBy', 'tiebreakPoints', 'tiebreakWinBy']) {
            const value = Number(document.querySelector(`[data-sport-score="${profile.id}:${key}"]`)?.value);
            if (!Number.isInteger(value) || value < 1) {
              alert(`${profile.name}: scoring values must be positive whole numbers.`);
              return;
            }
            profile.scoring[key] = value;
          }
          profile.scoring.tiebreakAt = profile.scoring.gamesToWin;
        } else {
          for (const key of ['pointsToWin', 'winBy']) {
            const value = Number(document.querySelector(`[data-sport-score="${profile.id}:${key}"]`)?.value);
            if (!Number.isInteger(value) || value < 1) {
              alert(`${profile.name}: scoring values must be positive whole numbers.`);
              return;
            }
            profile.scoring[key] = value;
          }
          const capInput = document.querySelector(`[data-sport-score="${profile.id}:cap"]`);
          const cap = Number(capInput?.value);
          if (capInput?.value.trim() && (!Number.isInteger(cap) || cap < profile.scoring.pointsToWin)) {
            alert(`${profile.name}: the point cap must be at least the points-to-win value.`);
            return;
          }
          profile.scoring.cap = capInput?.value.trim() ? cap : null;
        }
      }
      const nextSettings = {
        ...st,
        enabled_sports,
        sport_profiles,
        require_confirmation: document.getElementById('setReqConf').checked,
        provisional_enabled: document.getElementById('setProv').checked,
        fee_enabled: document.getElementById('setFeeOn').checked,
        fee_label: document.getElementById('setFeeLabel').value.trim() || 'Club / Tournament Entry',
        fee_amount_inr: Math.max(1, Number(document.getElementById('setFeeAmt').value) || 200),
        upi_id: document.getElementById('setUpiId').value.trim(),
      };
      const newPin = document.getElementById('setNewPin').value.trim();
      const pinHash = newPin ? await DB.sha256Hex(newPin) : undefined;
      S.data.settings = nextSettings;
      if (pinHash !== undefined) S.data.admin_pin_hash = pinHash;
      if (!enabled_sports.includes(S.activeSport)) {
        S.activeSport = enabled_sports[0];
        localStorage.setItem(`sq_elo_active_sport_${S.slug}`, S.activeSport);
      }
      recalcAll();
      let cloudSyncError = null;
      try {
        if (!S.viewMode) await DB.updateGroupSettings(S.slug, S.name, nextSettings, pinHash);
      } catch (error) {
        cloudSyncError = error;
      }
      closeModal();
      renderSportSwitcher();
      const defaultFormat = SquashSports.getProfile(S.data.settings, S.activeSport).defaultFormat;
      document.querySelectorAll('#fmtToggle .tgl-btn').forEach((button) => {
        button.classList.toggle('on', button.dataset.f === defaultFormat);
      });
      renderGameInputs();
      refreshAll();
      if (cloudSyncError) toast('⚠️ Settings saved locally; cloud sync failed: ' + cloudSyncError.message);
      else toast('✅ Group settings saved!');
    });
  }

  function openPaymentsModal() {
    const st = S.data.settings || { ...DB.DEFAULT_SETTINGS };
    const rzpReady = PAY.isRazorpayReady();
    const upiId = st.upi_id || (window.SQUASH_CONFIG && window.SQUASH_CONFIG.DEFAULT_UPI_ID) || '';
    const amount = Number(st.fee_amount_inr || 200);
    const label = st.fee_label || 'Club / Tournament Entry';
    const playerOpts = S.data.players.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    const paidList = (S.data.payments || []).filter((p) => p.status === 'paid');

    const statusNote = rzpReady
      ? '<div class="info" style="margin-bottom:10px">✅ <strong>Razorpay Connected</strong> — supports UPI, Cards &amp; Netbanking with server-verified receipts.</div>'
      : '<div class="info" style="margin-bottom:10px;background:var(--warn-bg);border-color:#f5c060;color:var(--warn)">⚙️ <strong>Razorpay Setup Pending:</strong> Add your free Supabase URL + Razorpay Test Key ID in <code>config.js</code> (see <code>SETUP.md</code>) to enable automated checkout.</div>';

    openModal(
      '💳 Club & Tournament Payments',
      `${statusNote}
      <div class="col" style="gap:10px;">
        <div class="fg"><label>Payment Purpose</label>
          <select id="payPurpose">
            <option value="group_fee">${esc(label)} — ₹${amount}</option>
            <option value="tournament_entry">Tournament Entry Fee</option>
            <option value="club_pro">Club Pro / Organizer Support (₹499)</option>
          </select>
        </div>
        <div class="fg"><label>Player</label><select id="payPlayer"><option value="">— Guest / Organizer —</option>${playerOpts}</select></div>
        <div class="fg"><label>Amount (INR ₹)</label><input type="number" id="payAmount" min="1" value="${amount}"/></div>
        <button class="btn btn-p" id="btnPayRazorpay" ${!rzpReady ? 'disabled' : ''}>💳 Pay ₹<span id="payBtnAmt">${amount}</span> via Razorpay</button>
        ${upiId ? `<a class="btn btn-o" id="btnPayUpi" href="${PAY.buildUpiLink({ upiId, name: S.name, amountInr: amount, note: label })}">📱 Pay via Direct UPI (0% fee)</a>` : ''}
      </div>
      <div class="slabel" style="margin-top:16px">Verified Payments (${paidList.length})</div>
      ${paidList.length ? paidList.slice(0, 8).map((p) => `<div class="bk-row"><span>${esc(p.payer_name || 'Member')} · <span style="font-size:.7rem;color:var(--txt3)">${esc(p.purpose)}</span></span><span class="bk-val" style="color:#16a34a">₹${Math.round(p.amount_paise / 100)} ✓</span></div>`).join('') : '<p style="font-size:.76rem;color:var(--txt3)">No verified Razorpay payments yet.</p>'}`
    );

    const amtInput = document.getElementById('payAmount');
    const purposeSel = document.getElementById('payPurpose');
    purposeSel?.addEventListener('change', () => {
      if (purposeSel.value === 'club_pro') amtInput.value = 499;
      else amtInput.value = amount;
      document.getElementById('payBtnAmt').textContent = amtInput.value;
    });
    amtInput?.addEventListener('input', () => {
      document.getElementById('payBtnAmt').textContent = amtInput.value || 0;
      const upiBtn = document.getElementById('btnPayUpi');
      if (upiBtn && upiId) {
        upiBtn.href = PAY.buildUpiLink({ upiId, name: S.name, amountInr: amtInput.value || amount, note: label });
      }
    });

    document.getElementById('btnPayRazorpay')?.addEventListener('click', () => {
      const pid = document.getElementById('payPlayer').value || null;
      const pname = pid ? getP(pid)?.name || 'Club Member' : 'Organizer';
      const purpose = purposeSel.value;
      const amt = Number(amtInput.value) || amount;
      PAY.startRazorpayCheckout({
        groupSlug: S.slug,
        groupName: S.name,
        playerId: pid,
        payerName: pname,
        purpose,
        amountInr: amt,
        description: `${S.name} — ${purpose}`,
        onSuccess: (payment) => {
          S.data.payments = [payment, ...(S.data.payments || [])];
          if (purpose === 'club_pro') S.data.settings.pro_unlocked = true;
          persistLocal();
          toast('✅ Payment verified & recorded!');
          openPaymentsModal();
        },
        onError: (msg) => toast('⚠️ ' + msg),
      });
    });
  }

  function copyClip(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t);
    return new Promise((res) => {
      const ta = document.createElement('textarea'); ta.value = t;
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); res();
    });
  }

  function toast(msg) {
    const old = document.querySelector('.toast'); if (old) old.remove();
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 2400);
  }

  function applyViewMode() {
    document.getElementById('viewBanner').style.display = S.viewMode ? 'block' : 'none';
    const ac = document.getElementById('addPlayerCard'); if (ac) ac.style.display = S.viewMode ? 'none' : '';
    const da = document.getElementById('dataActs'); if (da) da.style.display = S.viewMode ? 'none' : '';
    document.querySelectorAll('.more-admin-tools').forEach((tools) => {
      tools.style.display = S.viewMode ? 'none' : '';
    });
    const rp = document.querySelector('.pill[data-ps="record"]'); if (rp) rp.style.display = S.viewMode ? 'none' : '';
    const recordOption = document.querySelector('.mobile-pill-picker-wrap select[data-pill-picker="ps"] option[value="record"]');
    if (recordOption) recordOption.disabled = S.viewMode;
  }

  function switchPage(pg) {
    if (document.querySelector('.pg.on')?.id !== `pg-${pg}`) window.scrollTo(0, 0);
    if (pg === 'play' && S.viewMode && activePlaySec === 'record') {
      activePlaySec = 'matchups';
    }
    document.querySelectorAll('.pg').forEach((p) => p.classList.remove('on'));
    const t = document.getElementById('pg-' + pg); if (t) t.classList.add('on');
    const nh = pg === 'profile' ? (S.profileReturn || 'home') : pg;
    const navPage = nh === 'stats' || nh === 'legends' ? 'more' : nh;
    document.querySelectorAll('.nav button,.bnav-btn').forEach((b) => b.classList.toggle('on', b.dataset.pg === navPage));
    if (pg === 'home') { renderPlayers(); renderLeaderboard(); }
    else if (pg === 'play') renderPlay();
    else if (pg === 'stats') renderStatsPage();
    else if (pg === 'legends') renderLegendsPage();
    else if (pg === 'profile') renderProfile(S.profilePid);
    updateShare();
  }

  function refreshAll() {
    invalidateSC();
    const type = document.querySelector('#typeToggle .tgl-btn.on')?.dataset.t || 'singles';
    fillSelects(type);
    const active = document.querySelector('.pg.on')?.id;
    if (active === 'pg-home') { renderPlayers(); renderLeaderboard(); }
    else if (active === 'pg-play') renderPlay();
    else if (active === 'pg-stats') renderStatsPage();
    else if (active === 'pg-legends') renderLegendsPage();
    else if (active === 'pg-profile') renderProfile(S.profilePid);
    updateShare();
  }

  /* ═══════════════════════════════════════
     INIT & WELCOME
  ═══════════════════════════════════════ */
  async function init() {
    const { group: slug, mode, confirm: confirmMid, data: enc } = urlParams();
    if (!slug) { showWelcome(); return; }
    S.slug = slug;
    S.viewMode = mode === 'view';
    S.confirmTarget = confirmMid || null;
    S.urlData = null;
    showGroupLoading();

    if (enc) {
      try {
        const d = await decompressData(enc);
        if (d?.players && d?.matches) {
          S.urlData = d;
          S.data = d;
          S.storageSource = 'local';
        }
      } catch (e) { console.warn('URL data decode failed:', e); }
    }

    if (!S.urlData) {
      let loaded;
      let timeoutId;
      try {
        loaded = await Promise.race([
          DB.loadGroup(slug),
          new Promise((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error('Cloud group load timed out')), 12000);
          }),
        ]);
      } catch (error) {
        const hasLocalSnapshot = Boolean(localStorage.getItem(`sq_elo_${slug}`));
        if (error.message === 'Cloud group load timed out' && hasLocalSnapshot && !S.viewMode) {
          loaded = {
            source: 'local',
            exists: true,
            data: DB.loadLocalSnapshot(slug),
            isCreator: DB.isLocalCreator(slug),
            offlineFallback: true,
          };
        } else {
          console.error('Could not load shared group:', error);
          showGroupLoadError();
          return;
        }
      } finally {
        clearTimeout(timeoutId);
      }
      if (loaded.offlineFallback && (S.viewMode || !loaded.exists)) {
        showGroupLoadError();
        return;
      }
      S.storageSource = loaded.source;
      S.data = loaded.data;
      S.isCreator = Boolean(loaded.isCreator);
      if (loaded.source === 'cloud' && !loaded.exists && !S.viewMode) {
        // Auto-register direct links, preserving any existing local-only data.
        await DB.createGroup(slug, S.data.name || slug, '');
        S.isCreator = true;
        if (S.data.players.length || S.data.matches.length || S.data.tournaments.length || S.data.payments.length) {
          await DB.replaceAllGroupData(slug, S.data.name || slug, S.data);
        }
      }
    } else {
      S.isCreator = DB.isLocalCreator(slug);
    }

    document.getElementById('btnReset').style.display = S.isCreator && !S.viewMode ? '' : 'none';
    document.getElementById('btnDelGroup').style.display = S.isCreator && !S.viewMode ? '' : 'none';
    document.getElementById('btnRemoveGroup').style.display = S.isCreator ? 'none' : '';

    if (!S.data.tournaments) S.data.tournaments = [];
    if (!S.data.payments) S.data.payments = [];
    S.data.settings = DB.normalizeSettings(S.data.settings);
    const activeSportPreference = localStorage.getItem(`sq_elo_active_sport_${slug}`);
    const enabledSports = SquashSports.listEnabled(S.data.settings);
    S.activeSport = enabledSports.some((sport) => sport.id === activeSportPreference)
      ? activeSportPreference
      : S.data.settings.active_sport;
    renderSportSwitcher();
    const activeScoring = SquashSports.getProfile(S.data.settings, S.activeSport).scoring;
    document.querySelector('.match-points-control').style.display = activeScoring.kind === 'rally-points' ? '' : 'none';
    document.getElementById('matchPointsToWin').value = activeScoring.pointsToWin || '';
    const initialFormat = SquashSports.getProfile(S.data.settings, S.activeSport).defaultFormat;
    document.querySelectorAll('#fmtToggle .tgl-btn').forEach((button) => {
      button.classList.toggle('on', button.dataset.f === initialFormat);
    });
    for (const p of S.data.players) {
      if (p.tournament_wins === undefined) p.tournament_wins = 0;
      if (!Array.isArray(p.goals)) p.goals = [];
    }

    // Ensure consistent ratings from immutable match ledger
    const needsMig = S.data.players.some((p) => p.elo_s === undefined);
    if (needsMig || S.data.matches.length) {
      ELO.recalcAllData(S.data);
      persistLocal();
    }
    for (const player of S.data.players) {
      for (const sport of enabledSports) {
        ELO.ensureSportRating(player, sport.id, 'singles');
        ELO.ensureSportRating(player, sport.id, 'doubles');
      }
    }

    const meta = DB.getLocalGroups();
    S.name = S.data.name || meta[slug]?.name || slug;

    document.getElementById('welcomeScr').style.display = 'none';
    document.getElementById('appHdr').style.display = '';
    document.getElementById('appBnav').style.display = '';
    document.querySelectorAll('.pg').forEach((p) => (p.style.display = ''));
    document.getElementById('grpBadge').textContent = S.name;
    updateSyncBadge();
    document.getElementById('matchDate').value = new Date().toISOString().split('T')[0];

    applyViewMode();
    attachListeners();
    renderGameInputs();
    switchPage('home');

    // Subscribe to live cloud updates
    if (S.storageSource === 'cloud' && !S.urlData) {
      if (unsubscribeRealtime) unsubscribeRealtime();
      unsubscribeRealtime = DB.subscribeGroup(slug, async () => {
        const fresh = await DB.loadGroup(slug);
        if (fresh?.data) {
          S.data = fresh.data;
          ELO.recalcAllData(S.data);
          refreshAll();
        }
      });
    }

    // Handle 1-tap confirmation deep link from WhatsApp (?confirm=matchId)
    if (S.confirmTarget && !S.viewMode) {
      const target = S.data.matches.find((m) => m.id === S.confirmTarget && m.status === 'pending');
      if (target) {
        const tA = target.team_a.map((id) => getP(id)?.name || '?').join(' & ');
        const tB = target.team_b.map((id) => getP(id)?.name || '?').join(' & ');
        const w = target.winner === 'a' ? tA : tB;
        openModal(
          '⏳ Confirm Match Score',
          `<p style="font-size:.86rem;margin-bottom:12px;"><strong>${esc(tA)}</strong> vs <strong>${esc(tB)}</strong><br>Winner: <strong>🏆 ${esc(w)}</strong> (${target.score_a}–${target.score_b}) on ${target.date}</p>
          <div class="row" style="gap:8px;">
            <button class="btn btn-p" id="btnModalConfirmMatch">✅ Confirm &amp; Update ELO</button>
            <button class="btn btn-danger" id="btnModalVoidMatch">✕ Dispute / Void</button>
          </div>`
        );
        document.getElementById('btnModalConfirmMatch')?.addEventListener('click', async () => {
          closeModal();
          await confirmPendingMatch(target.id, 'WhatsApp Link');
        });
        document.getElementById('btnModalVoidMatch')?.addEventListener('click', async () => {
          closeModal();
          if (await requireAdminPin('void a match')) {
            await deleteMatch(target.id);
            refreshAll();
          }
        });
      }
    }
  }

  function showGroupLoading() {
    const welcome = document.getElementById('welcomeScr');
    welcome.style.display = 'flex';
    welcome.innerHTML = `<div class="wlc-card">
      <div class="wlc-badge">🏸</div>
      <h1>Opening group…</h1>
      <p class="sub">Loading the shared group's data.</p>
    </div>`;
  }

  function showGroupLoadError() {
    const welcome = document.getElementById('welcomeScr');
    welcome.style.display = 'flex';
    welcome.innerHTML = `<div class="wlc-card">
      <div class="wlc-badge">⚠️</div>
      <h1>Could not open group</h1>
      <p class="sub">Could not load this group's cloud data. Check your connection and Supabase permissions, then try again.</p>
      <button class="btn btn-p" id="btnRetryGroupLoad" style="width:100%">Try Again</button>
    </div>`;
    document.getElementById('appHdr').style.display = 'none';
    document.getElementById('appBnav').style.display = 'none';
    document.querySelectorAll('.pg').forEach((page) => (page.style.display = 'none'));
    document.getElementById('viewBanner').style.display = 'none';
    document.getElementById('btnRetryGroupLoad').addEventListener('click', () => location.reload());
  }

  function cloudSetupErrorMessage(error) {
    const message = error?.message || String(error);
    if (/anonymous sign.?ins? are disabled/i.test(message)) {
      return `${message} Enable Authentication → Sign In / Providers → Anonymous Sign-Ins in the Supabase dashboard.`;
    }
    if (/relation .* does not exist|column .* does not exist|could not find the table|schema cache/i.test(message)) {
      return `${message} Apply the current supabase/schema.sql in the Supabase SQL Editor.`;
    }
    return `Supabase request failed: ${message}`;
  }

  function setCloudSetupStatus(message, isError = false) {
    const status = document.getElementById('supabaseSetupStatus');
    if (!status) return;
    status.textContent = message;
    status.classList.toggle('error', isError);
  }

  async function runCloudSetupCheck() {
    const button = document.getElementById('btnCheckSupabase');
    if (button) button.disabled = true;
    setCloudSetupStatus('Checking Supabase sign-in and database access…');
    try {
      const result = await DB.checkCloudSetup();
      setCloudSetupStatus(result.message);
    } catch (error) {
      console.error('Supabase setup check failed:', error);
      setCloudSetupStatus(cloudSetupErrorMessage(error), true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  function showWelcome() {
    const sportSwitcher = document.getElementById('sportSwitcher');
    if (sportSwitcher) sportSwitcher.style.display = 'none';
    document.getElementById('welcomeScr').style.display = 'flex';
    document.getElementById('appHdr').style.display = 'none';
    document.getElementById('appBnav').style.display = 'none';
    document.querySelectorAll('.pg').forEach((p) => (p.style.display = 'none'));
    document.getElementById('viewBanner').style.display = 'none';
    const setupButton = document.getElementById('btnCheckSupabase');
    if (setupButton) setupButton.onclick = runCloudSetupCheck;
    void runCloudSetupCheck();

    const meta = DB.getLocalGroups();
    const slugs = Object.keys(meta).sort((a, b) => (meta[b].lastAccessed || '').localeCompare(meta[a].lastAccessed || ''));
    const sec = document.getElementById('existingSec'), list = document.getElementById('existingList');
    if (slugs.length) {
      sec.style.display = '';
      list.innerHTML = slugs
        .map((s) => {
          const g = meta[s];
          return `<div class="grp-row"><div><div class="grp-row-name">${esc(g.name || s)}</div><div class="grp-row-meta">${g.playerCount || 0} players · ${g.matchCount || 0} matches</div></div><button class="btn btn-o btn-sm" data-sl="${esc(s)}">Open →</button></div>`;
        })
        .join('');
      list.querySelectorAll('[data-sl]').forEach((b) =>
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          location.href = buildURL(b.dataset.sl, '', '');
        })
      );
    } else sec.style.display = 'none';

    const ni = document.getElementById('newName'), si = document.getElementById('newSlug');
    ni.addEventListener('input', () => {
      if (!ni.value.trim()) {
        si.value = '';
        return;
      }
      si.dataset.suffix = si.dataset.suffix || randomCodeSuffix();
      si.value = generatedGroupCode(ni.value, si.dataset.suffix);
    });

    document.getElementById('btnCreate').addEventListener('click', async () => {
      const name = ni.value.trim();
      if (!name) { alert('Enter a group name.'); return; }
      si.dataset.suffix = si.dataset.suffix || randomCodeSuffix();
      si.value = generatedGroupCode(name, si.dataset.suffix);
      let s = si.value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      if (!s) { alert('Enter a valid group code.'); return; }
      const pin = document.getElementById('newAdminPin').value.trim();
      try {
        let created = false;
        for (let attempt = 0; attempt < 4; attempt++) {
          if (DB.getLocalGroups()[s]) {
            si.dataset.suffix = randomCodeSuffix();
            s = generatedGroupCode(name, si.dataset.suffix);
            si.value = s;
            continue;
          }
          try {
            await DB.createGroup(s, name, pin);
            created = true;
            break;
          } catch (error) {
            if (error.code === '23505' && attempt < 3) {
              si.dataset.suffix = randomCodeSuffix();
              s = generatedGroupCode(name, si.dataset.suffix);
              si.value = s;
              continue;
            }
            throw error;
          }
        }
        if (!created) throw new Error('Could not generate an unused group code. Try again.');
        location.href = buildURL(s, '', '');
      } catch (err) {
        const message = cloudSetupErrorMessage(err);
        setCloudSetupStatus(message, true);
        alert('Could not create group: ' + message);
      }
    });

    document.getElementById('btnJoinSlug').addEventListener('click', () => {
      const s = document.getElementById('joinSlug').value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      if (!s) { alert('Enter a group code.'); return; }
      location.href = buildURL(s, '', '');
    });

    [ni, si].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('btnCreate').click(); }));
  }

  /* ═══════════════════════════════════════
     EVENT LISTENERS
  ═══════════════════════════════════════ */
  function attachListeners() {
    document.getElementById('activeSportSelect')?.addEventListener('change', (event) => {
      S.activeSport = event.target.value;
      localStorage.setItem(`sq_elo_active_sport_${S.slug}`, S.activeSport);
      const activeScoring = SquashSports.getProfile(S.data.settings, S.activeSport).scoring;
      document.querySelector('.match-points-control').style.display = activeScoring.kind === 'rally-points' ? '' : 'none';
      document.getElementById('matchPointsToWin').value = activeScoring.pointsToWin || '';
      lastMuSuggestions = [];
      quickScoreChoice = null;
      renderSportSwitcher();
      const currentType = document.querySelector('#typeToggle .tgl-btn.on')?.dataset.t || 'singles';
      fillSelects(currentType);
      const format = SquashSports.getProfile(S.data.settings, S.activeSport).defaultFormat;
      document.querySelectorAll('#fmtToggle .tgl-btn').forEach((button) => {
        button.classList.toggle('on', button.dataset.f === format);
      });
      renderGameInputs();
      refreshAll();
    });

    document.getElementById('matchPointsToWin')?.addEventListener('input', () => {
      if (quickScoreMode) return;
      const profile = SquashSports.getProfile(S.data.settings, S.activeSport);
      if (profile.scoring.kind !== 'rally-points') return;
      const value = Number(document.getElementById('matchPointsToWin').value);
      const isDoubles = document.querySelector('#typeToggle .tgl-btn.on')?.dataset.t === 'doubles';
      const scoreLabel = document.getElementById(isDoubles ? 'dScoreLbl' : 'sScoreLbl');
      if (scoreLabel && Number.isInteger(value) && value > 0) {
        scoreLabel.textContent = `Point-by-point scores (${value} to win; win by ${profile.scoring.winBy}${profile.scoring.cap ? `, cap ${profile.scoring.cap}` : ''})`;
      }
      const pfx = isDoubles ? 'd' : 's';
      const fmt = document.querySelector('#fmtToggle .tgl-btn.on')?.dataset.f;
      const maxGames = fmt === 'bo5' ? 5 : fmt === 'bo3' ? 3 : 1;
      for (let i = 1; i <= maxGames; i++) window._sc(pfx, i);
    });

    document.getElementById('btnOpenSettings')?.addEventListener('click', openGroupSettingsModal);
    document.getElementById('btnOpenPayments')?.addEventListener('click', openPaymentsModal);
    document.getElementById('btnWaLeaderboard')?.addEventListener('click', async () => {
      const lbType = document.querySelector('#lbTypeToggle .tgl-btn.on')?.dataset.lt || 'singles';
      try {
        const url = await buildGroupShareUrl('view');
        WA.shareLeaderboard(
          S.slug,
          S.name,
          S.data.players,
          lbType,
          S.activeSport,
          SquashSports.getProfile(S.data.settings, S.activeSport).name,
          url
        );
      } catch (error) {
        toast('⚠️ Could not generate a view-only share link: ' + error.message);
      }
    });

    document.getElementById('btnToggleScoreMemory')?.addEventListener('click', () => {
      const isDoubles = document.querySelector('#typeToggle .tgl-btn.on')?.dataset.t === 'doubles';
      const gameWrap = document.getElementById(isDoubles ? 'dGames' : 'sGames');
      const hasEnteredScores = [...(gameWrap?.querySelectorAll('input') || [])].some((input) => input.value.trim());
      if ((hasEnteredScores || (quickScoreMode && quickScoreChoice)) &&
          !confirm('Switching score-entry styles will clear the current match score. Continue?')) return;
      quickScoreMode = !quickScoreMode;
      quickScoreChoice = null;
      renderGameInputs();
      document.getElementById('recordResult').innerHTML = '';
    });

    // Match type toggle
    document.getElementById('typeToggle').addEventListener('click', (e) => {
      if (!e.target.classList.contains('tgl-btn') || e.target.disabled) return;
      document.querySelectorAll('#typeToggle .tgl-btn').forEach((b) => b.classList.remove('on'));
      e.target.classList.add('on');
      const isDbl = e.target.dataset.t === 'doubles';
      document.getElementById('singlesForm').style.display = isDbl ? 'none' : 'block';
      document.getElementById('doublesForm').style.display = isDbl ? 'block' : 'none';
      quickScoreChoice = null;
      fillSelects(e.target.dataset.t);
      renderGameInputs();
      document.getElementById('recordResult').innerHTML = '';
    });

    // Format toggle
    document.getElementById('fmtToggle').addEventListener('click', (e) => {
      if (!e.target.classList.contains('tgl-btn') || e.target.disabled) return;
      document.querySelectorAll('#fmtToggle .tgl-btn').forEach((b) => b.classList.remove('on'));
      e.target.classList.add('on');
      quickScoreChoice = null;
      renderGameInputs();
      document.getElementById('recordResult').innerHTML = '';
    });

    // Refresh Quick Score player labels when player dropdowns change
    ['sPA', 'sPB'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => {
        if (quickScoreMode) {
          renderQuickInputs();
        }
      });
    });

    // Add player
    document.getElementById('btnAddPlayer').addEventListener('click', async () => {
      if (S.viewMode) return;
      const n = document.getElementById('newPlayerName').value.trim();
      if (!n) { alert('Enter a player name.'); return; }
      if (getPByName(n)) { alert('Player already exists.'); return; }
      const p = { id: genId(), name: n, elo_s: 1000, elo_d: 1000, matches_played: 0, wins: 0, losses: 0, mp_s: 0, w_s: 0, l_s: 0, mp_d: 0, w_d: 0, l_d: 0, sport_ratings: {}, goals: [], tournament_wins: 0 };
      S.data.players.push(p);
      persistLocal();
      try { await DB.addPlayer(S.slug, p); } catch (err) { toast('⚠️ Cloud sync issue: ' + err.message); }
      document.getElementById('newPlayerName').value = '';
      refreshAll();
    });
    document.getElementById('newPlayerName').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('btnAddPlayer').click(); });

    // Record match
    document.getElementById('btnRecord').addEventListener('click', async () => {
      if (S.viewMode) return;
      const isDbl = document.querySelector('#typeToggle .tgl-btn.on').dataset.t === 'doubles';
      const fmt = document.querySelector('#fmtToggle .tgl-btn.on').dataset.f;
      const entryMode = quickScoreMode ? 'quick' : 'detailed';
      const date = document.getElementById('matchDate').value || new Date().toISOString().split('T')[0];
      const res = document.getElementById('recordResult');
      const pfx = isDbl ? 'd' : 's';

      let team_a, team_b;
      if (!isDbl) {
        const pa = document.getElementById('sPA').value, pb = document.getElementById('sPB').value;
        if (!pa || !pb) { res.innerHTML = '<p style="color:var(--danger);margin-top:10px">Select both players.</p>'; return; }
        if (pa === pb) { res.innerHTML = '<p style="color:var(--danger);margin-top:10px">A player cannot play against themselves.</p>'; return; }
        team_a = [pa]; team_b = [pb];
      } else {
        const a1 = document.getElementById('dA1').value, a2 = document.getElementById('dA2').value, b1 = document.getElementById('dB1').value, b2 = document.getElementById('dB2').value;
        if (!a1 || !a2 || !b1 || !b2) { res.innerHTML = '<p style="color:var(--danger);margin-top:10px">Select all four players.</p>'; return; }
        if (new Set([a1, a2, b1, b2]).size !== 4) { res.innerHTML = '<p style="color:var(--danger);margin-top:10px">All four players must be unique.</p>'; return; }
        team_a = [a1, a2]; team_b = [b1, b2];
      }

      let games = [], sa = 0, sb = 0;
      if (entryMode === 'quick') {
        if (!quickScoreChoice) { res.innerHTML = '<p style="color:var(--danger);margin-top:10px">Tap a Quick Final Score above.</p>'; return; }
        sa = quickScoreChoice.sa;
        sb = quickScoreChoice.sb;
      } else {
        const profile = SquashSports.getProfile(S.data.settings, S.activeSport);
        const selectedPoints = Number(document.getElementById('matchPointsToWin')?.value);
        if (profile.scoring.kind === 'rally-points' && (!Number.isInteger(selectedPoints) || selectedPoints < 1 || selectedPoints > 99 || (profile.scoring.cap && selectedPoints > profile.scoring.cap))) {
          res.innerHTML = `<p style="color:var(--danger);margin-top:10px">Choose a whole number of points between 1 and ${profile.scoring.cap || 99}.</p>`;
          return;
        }
        const scoring = profile.scoring.kind === 'rally-points' && Number.isInteger(selectedPoints)
          ? { ...profile.scoring, pointsToWin: selectedPoints }
          : profile.scoring;
        const maxG = fmt === 'bo5' ? 5 : fmt === 'bo3' ? 3 : 1;
        const winTarget = fmt === 'bo5' ? 3 : fmt === 'bo3' ? 2 : 1;
        for (let i = 1; i <= maxG; i++) {
          const av = parseInt(document.getElementById(`${pfx}_g${i}_a`)?.value, 10);
          const bv = parseInt(document.getElementById(`${pfx}_g${i}_b`)?.value, 10);
          if (Number.isNaN(av) || Number.isNaN(bv)) {
            if (i <= winTarget) {
              res.innerHTML = `<p style="color:var(--danger);margin-top:10px">Fill at least ${winTarget} score${winTarget > 1 ? 's' : ''}.</p>`;
              return;
            }
            break;
          }
          if (profile.scoring.kind === 'sets') {
            const tieBreakA = parseInt(document.getElementById(`${pfx}_tb${i}_a`)?.value, 10);
            const tieBreakB = parseInt(document.getElementById(`${pfx}_tb${i}_b`)?.value, 10);
            const setWinner = SquashSports.setWinner(av, bv, tieBreakA, tieBreakB, profile.scoring);
            if (!setWinner) {
              res.innerHTML = `<p style="color:var(--danger);margin-top:10px">Set ${i} needs a valid ${profile.scoring.gamesToWin}-game score; for ${profile.scoring.tiebreakAt + 1}–${profile.scoring.tiebreakAt}, enter a valid tiebreak score.</p>`;
              return;
            }
            const set = { a: av, b: bv };
            if (Math.max(av, bv) === profile.scoring.tiebreakAt + 1 && Math.min(av, bv) === profile.scoring.tiebreakAt) {
              set.tiebreak_a = tieBreakA;
              set.tiebreak_b = tieBreakB;
            }
            games.push(set);
            if (setWinner === 'a') sa++;
            else sb++;
          } else {
            if (!SquashSports.isWinningRallyGame(av, bv, scoring)) {
              res.innerHTML = `<p style="color:var(--danger);margin-top:10px">Game ${i} must reach ${scoring.pointsToWin} and be won by ${scoring.winBy}${scoring.cap ? ` (maximum ${scoring.cap})` : ''}.</p>`;
              return;
            }
            games.push({ a: av, b: bv, points_to_win: scoring.pointsToWin });
            if (av > bv) sa++;
            else sb++;
          }
          if (sa === winTarget || sb === winTarget) {
            const extraScores = Array.from({ length: maxG - i }, (_, index) => index + i + 1)
              .some((setIndex) => document.getElementById(`${pfx}_g${setIndex}_a`)?.value || document.getElementById(`${pfx}_g${setIndex}_b`)?.value);
            if (extraScores) {
              res.innerHTML = '<p style="color:var(--danger);margin-top:10px">Scores cannot include games after the match is decided.</p>';
              return;
            }
            break;
          }
        }
        if (sa !== winTarget && sb !== winTarget) {
          res.innerHTML = `<p style="color:var(--danger);margin-top:10px">Winner must reach ${winTarget} ${profile.scoring.kind === 'sets' ? 'sets' : 'games'}. Current: ${sa}–${sb}.</p>`;
          return;
        }
      }

      const match = await recordMatch({
        date,
        type: isDbl ? 'doubles' : 'singles',
        sport_id: S.activeSport,
        format: fmt,
        team_a,
        team_b,
        games,
        points_to_win: entryMode === 'detailed' ? Number(document.getElementById('matchPointsToWin')?.value) : undefined,
        score_a: sa,
        score_b: sb,
      });
      if (match.status === 'confirmed') rotateMuWaitlist(match);
      quickScoreChoice = null;
      quickScoreMode = false;
      renderGameInputs();
      refreshAll();

      const wTeam = match.winner === 'a' ? team_a : team_b;
      const wNames = wTeam.map((id) => getP(id)?.name || '?').join(' & ');
      const wPts = match.winner === 'a' ? match.total_pts.a : match.total_pts.b, lPts = match.winner === 'a' ? match.total_pts.b : match.total_pts.a;
      const chips = Object.entries(match.elo_changes)
        .map(([pid, ch]) => {
          const nm = getP(pid)?.name || '?';
          return `<div class="elo-chip ${ch > 0 ? 'elo-win' : 'elo-lose'}" onclick="window._showEloBreakdown('${match.id}','${pid}')" title="Tap for ELO math breakdown">${esc(nm)}: ${ch > 0 ? '+' : ''}${ch} ⓘ</div>`;
        })
        .join('');
      const bonusList = []; const seen = new Set();
      for (const [, b] of Object.entries(match.bonuses || {})) {
        if (b.underdog && !seen.has('ud')) { bonusList.push('🐶 Underdog'); seen.add('ud'); }
        if (b.streak > 0 && !seen.has('s' + b.streak)) { bonusList.push(`🔥 Streak ×${b.streak}`); seen.add('s' + b.streak); }
        if (b.seven_nil > 0 && !seen.has('n' + b.seven_nil)) { bonusList.push(`💀 7-Nil ×${b.seven_nil} (+${b.seven_nil * 15})`); seen.add('n' + b.seven_nil); }
        if (b.sweep > 0 && !seen.has('sweep')) { bonusList.push(`⚡ Sweep (+${b.sweep})`); seen.add('sweep'); }
      }
      if (match.point_diff_bonus > 0) bonusList.push(`📊 Point diff +${match.point_diff_bonus}`);
      const typeLabel = isDbl ? 'Doubles' : 'Singles';
      const isPending = match.status === 'pending';

      res.innerHTML = `<div class="res-card${isPending ? ' pending' : ''}">
        <div class="res-title">${isPending ? '⏳ Logged — Waiting Opponent Confirmation' : `✅ ${esc(wNames)} wins!`} <span style="font-size:.8rem;font-weight:500;color:var(--text-2)">(${typeLabel})</span></div>
        <div class="res-meta">
          <div class="res-mi"><div class="res-mlbl">${SquashSports.getProfile(S.data.settings, S.activeSport).scoring.kind === 'sets' ? 'Sets' : 'Games'}</div><strong>${match.score_a}–${match.score_b}</strong></div>
          ${games.length ? `<div class="res-mi"><div class="res-mlbl">Points</div><strong>${wPts}–${lPts}</strong></div>` : '<div class="res-mi"><div class="res-mlbl">Entry</div><strong>⚡ Quick</strong></div>'}
          ${match.point_diff_bonus > 0 ? `<div class="res-mi"><div class="res-mlbl">Diff Bonus</div><strong style="color:var(--court-mid)">+${match.point_diff_bonus}</strong></div>` : ''}
        </div>
        <div style="font-size:.7rem;font-weight:700;color:var(--text-3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:7px">${isPending ? 'Projected ' : ''}${typeLabel} ELO Changes (tap chip for math)</div>
        <div class="elo-grid">${chips}</div>
        ${bonusList.length ? `<div class="bonus-row">${bonusList.map((b) => `<span class="badge b-pd">${b}</span>`).join('')}</div>` : ''}
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-wa btn-sm" onclick="window._waShareMatch('${match.id}')">💬 ${isPending ? 'Share Pending Result' : 'Share Result on WhatsApp'}</button>
          <button type="button" class="btn btn-ghost btn-sm" onclick="window._shareMatchCard('${match.id}')">🖼 ${isPending ? 'Projected match card' : 'Share match card'}</button>
        </div>
      </div>`;
    });

    // Balanced Matchups buttons
    document.getElementById('btnMuAll')?.addEventListener('click', () => {
      selectedMuPlayers = new Set(S.data.players.map((p) => p.id));
      renderMatchupsPage();
    });
    document.getElementById('btnMuClear')?.addEventListener('click', () => {
      selectedMuPlayers.clear();
      lastMuSuggestions = [];
      document.getElementById('muResults').innerHTML = '';
      renderMatchupsPage();
    });
    document.getElementById('btnMuQueueSelected')?.addEventListener('click', () => {
      for (const id of selectedMuPlayers) {
        if (!muWaitlist.includes(id)) muWaitlist.push(id);
      }
      selectedMuPlayers.clear();
      saveMuWaitlist();
      lastMuSuggestions = [];
      document.getElementById('muResults').innerHTML = '';
      renderMatchupsPage();
    });
    document.getElementById('btnMuQueueClear')?.addEventListener('click', () => {
      if (!muWaitlist.length) return;
      muWaitlist = [];
      saveMuWaitlist();
      lastMuSuggestions = [];
      document.getElementById('muResults').innerHTML = '';
      renderMatchupsPage();
    });
    document.getElementById('btnGenMatchups')?.addEventListener('click', () => {
      loadMuWaitlist();
      const selectedIds = [...new Set([...muWaitlist, ...selectedMuPlayers])];
      const recent = confirmedMatches().filter((match) => match.type === 'doubles').slice(-12);
      lastMuSuggestions = ELO.generateBalancedDoubles(S.data.players, selectedIds, S.activeSport, recent);
      renderMuSuggestions(lastMuSuggestions);
    });

    // H2H type toggle (registered once)
    document.getElementById('h2hTypeToggle')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ht]');
      if (!btn) return;
      document.querySelectorAll('[data-ht]').forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
      activeH2HType = btn.dataset.ht;
      if (activeLegendsSec === 'h2h') renderH2H(activeH2HType);
    });

    // Leaderboard type toggle
    document.getElementById('lbTypeToggle').addEventListener('click', (e) => {
      if (!e.target.classList.contains('tgl-btn')) return;
      document.querySelectorAll('#lbTypeToggle .tgl-btn').forEach((b) => b.classList.remove('on'));
      e.target.classList.add('on');
      renderLeaderboard();
    });

    // Delete handlers
    window._delPlayer = async function (pid) {
      if (S.viewMode) return;
      const p = getP(pid); if (!p) return;
      if (!(await requireAdminPin(`remove "${p.name}"`))) return;
      if (!confirm(`Remove "${p.name}" and all their matches?`)) return;
      S.data.players = S.data.players.filter((x) => x.id !== pid);
      S.data.matches = S.data.matches.filter((m) => ![...m.team_a, ...m.team_b].includes(pid));
      await DB.deletePlayerAndMatches(S.slug, pid);
      recalcAll();
      await DB.syncRecalculatedState(S.slug, S.name, S.data);
      refreshAll();
    };

    window._delMatch = async function (mid) {
      if (S.viewMode) return;
      if (!(await requireAdminPin('delete a match'))) return;
      if (!confirm('Delete this match and reverse ELO changes?')) return;
      if (await deleteMatch(mid)) refreshAll();
    };

    // Export / Import / Reset / Delete Group
    document.getElementById('btnExport').addEventListener('click', () => {
      const b = new Blob([JSON.stringify(S.data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `tacticore-${S.slug}.json`; a.click();
    });
    document.getElementById('btnImport').addEventListener('click', () => { if (!S.viewMode) document.getElementById('importFile').click(); });
    document.getElementById('importFile').addEventListener('change', function (e) {
      if (S.viewMode) return;
      const f = e.target.files[0]; if (!f) return;
      const r = new FileReader();
      r.onload = async (ev) => {
        const previousData = S.data;
        try {
          if (!(await requireAdminPin('import group data'))) return;
          const imp = JSON.parse(ev.target.result);
          if (!Array.isArray(imp.players) || !Array.isArray(imp.matches)) throw new Error('The file is missing players or matches.');
          if (!confirm(`Import ${imp.players.length} players & ${imp.matches.length} matches? Replaces current data.`)) return;
          S.data = { ...S.data, ...imp, settings: { ...DB.DEFAULT_SETTINGS, ...(imp.settings || {}) } };
          recalcAll();
          await DB.replaceAllGroupData(S.slug, S.name, S.data);
          refreshAll();
          toast('✅ Imported successfully!');
        } catch (error) {
          S.data = previousData;
          recalcAll();
          refreshAll();
          console.error('Group import failed:', error);
          alert('Could not import file: ' + error.message);
        }
      };
      r.readAsText(f); e.target.value = '';
    });

    document.getElementById('btnReset').addEventListener('click', async () => {
      if (S.viewMode || !S.isCreator) return;
      if (!(await requireAdminPin('reset the group'))) return;
      if (confirm('Delete ALL players and matches?') && confirm('Final confirmation — cannot be undone.')) {
        try {
          await DB.resetGroupCloud(S.slug, S.name);
          S.data = { ...S.data, players: [], matches: [], tournaments: [], settings: DB.defaultSettings() };
          refreshAll();
          document.getElementById('recordResult').innerHTML = '';
        } catch (error) {
          alert('Could not reset group: ' + error.message);
        }
      }
    });

    document.getElementById('btnDelGroup').addEventListener('click', async () => {
      if (S.viewMode || !S.isCreator) return;
      if (!(await requireAdminPin('delete this group permanently'))) return;
      if (!confirm(`Delete group "${S.name}" permanently?`)) return;
      try {
        await DB.deleteGroup(S.slug);
        location.href = location.origin + location.pathname;
      } catch (error) {
        alert('Could not delete group: ' + error.message);
      }
    });

    document.getElementById('btnRemoveGroup').addEventListener('click', () => {
      if (S.isCreator) return;
      if (!confirm(`Remove "${S.name}" from this device? The shared group will not be deleted.`)) return;
      DB.removeGroupFromDevice(S.slug);
      location.href = location.origin + location.pathname;
    });

    document.getElementById('btnSwitch').addEventListener('click', () => { location.href = location.origin + location.pathname; });
    updateShare();
  }

  /* ═══════════════════════════════════════
     STATS ENGINE (Confirmed matches only)
  ═══════════════════════════════════════ */
  let _sc = null;
  const SC = () => _sc || (_sc = buildSC());
  function invalidateSC() { _sc = null; }

  function buildSC() {
    const ps = S.data.players, pids = ps.map((p) => p.id);
    const cm = confirmedMatches();
    if (!ps.length || !cm.length) return _emptySC(pids);
    const eS = {}, eD = {}, pkS = {}, pkD = {};
    const strS = {}, strD = {}, lsS = {}, lsD = {};
    const loseStr = {}, maxLStr = {};
    const nilW = {}, bo3W = {}, bo5W = {}, swptN = {};
    const upS = {}, upD = {}, upCnt = {};
    const mGn = {}, mLs = {}, monthG = {}, sos = {};
    for (const pid of pids) {
      eS[pid] = 1000; eD[pid] = 1000;
      pkS[pid] = { elo: 1000, date: null }; pkD[pid] = { elo: 1000, date: null };
      strS[pid] = 0; strD[pid] = 0; lsS[pid] = { len: 0, end: null }; lsD[pid] = { len: 0, end: null };
      loseStr[pid] = 0; maxLStr[pid] = { len: 0, end: null };
      nilW[pid] = 0; bo3W[pid] = 0; bo5W[pid] = 0; swptN[pid] = 0;
      upCnt[pid] = 0; mGn[pid] = { val: 0, date: null }; mLs[pid] = { val: 0, date: null };
      monthG[pid] = {}; sos[pid] = { sum: 0, n: 0 };
    }
    const thS = [], thD = [];
    let kS = null, kD = null, kSt = null, kDt = null;
    const sorted = [...cm].sort((a, b) => new Date(a.date) - new Date(b.date));
    for (const m of sorted) {
      const isSing = m.type === 'singles';
      const wT = m.winner === 'a' ? m.team_a : m.team_b;
      const lT = m.winner === 'a' ? m.team_b : m.team_a;
      const ge = (id) => (isSing ? (eS[id] || 1000) : (eD[id] || 1000));
      const wAvg = wT.reduce((s, id) => s + ge(id), 0) / wT.length;
      const lAvg = lT.reduce((s, id) => s + ge(id), 0) / lT.length;
      const gap = Math.round(lAvg - wAvg);
      for (const pid of wT) { sos[pid].sum += lAvg; sos[pid].n++; }
      for (const pid of lT) { sos[pid].sum += wAvg; sos[pid].n++; }
      if (gap > 0) for (const pid of wT) {
        upCnt[pid]++;
        const opp = lT.map((id) => getP(id)?.name || '?').join(' & ');
        if (isSing) { if (!upS[pid] || gap > upS[pid].gap) upS[pid] = { gap, date: m.date, opp }; }
        else { if (!upD[pid] || gap > upD[pid].gap) upD[pid] = { gap, date: m.date, opp }; }
      }
      const wnils = m.winner === 'a' ? (m.seven_nil_a || 0) : (m.seven_nil_b || 0);
      for (const pid of wT) nilW[pid] += wnils;
      const sa = m.score_a, sb = m.score_b;
      const swept = (m.format === 'bo3' && (sa === 0 || sb === 0)) || (m.format === 'bo5' && (sa === 0 || sb === 0));
      if (m.format === 'bo3' && ((sa === 2 && sb === 0) || (sa === 0 && sb === 2))) for (const pid of wT) bo3W[pid]++;
      if (m.format === 'bo5' && ((sa === 3 && sb === 0) || (sa === 0 && sb === 3))) for (const pid of wT) bo5W[pid]++;
      if (swept) for (const pid of lT) swptN[pid]++;
      for (const [pid, ch] of Object.entries(m.elo_changes || {})) {
        if (!pids.includes(pid)) continue;
        const mo = m.date.slice(0, 7);
        monthG[pid][mo] = (monthG[pid][mo] || 0) + ch;
        if (ch > 0 && ch > mGn[pid].val) mGn[pid] = { val: ch, date: m.date };
        if (ch < 0 && -ch > mLs[pid].val) mLs[pid] = { val: -ch, date: m.date };
        if (isSing) { eS[pid] = (eS[pid] || 1000) + ch; if (eS[pid] > pkS[pid].elo) pkS[pid] = { elo: eS[pid], date: m.date }; }
        else { eD[pid] = (eD[pid] || 1000) + ch; if (eD[pid] > pkD[pid].elo) pkD[pid] = { elo: eD[pid], date: m.date }; }
      }
      for (const pid of [...m.team_a, ...m.team_b]) {
        const won = wT.includes(pid);
        if (isSing) {
          if (won) { strS[pid]++; if (strS[pid] > lsS[pid].len) lsS[pid] = { len: strS[pid], end: m.date }; loseStr[pid] = 0; }
          else { strS[pid] = 0; loseStr[pid]++; if (loseStr[pid] > maxLStr[pid].len) maxLStr[pid] = { len: loseStr[pid], end: m.date }; }
        } else {
          if (won) { strD[pid]++; if (strD[pid] > lsD[pid].len) lsD[pid] = { len: strD[pid], end: m.date }; }
          else strD[pid] = 0;
        }
      }
      if (pids.length > 1) {
        if (isSing) {
          const nk = pids.reduce((b, id) => ((eS[id] || 0) > (eS[b] || 0) ? id : b), pids[0]);
          if (nk !== kS) { if (kS) thS.push({ pid: kS, start: kSt, end: m.date, days: Math.max(1, Math.floor((new Date(m.date) - new Date(kSt)) / 864e5)) }); kS = nk; kSt = m.date; }
        } else {
          const nk = pids.reduce((b, id) => ((eD[id] || 0) > (eD[b] || 0) ? id : b), pids[0]);
          if (nk !== kD) { if (kD) thD.push({ pid: kD, start: kDt, end: m.date, days: Math.max(1, Math.floor((new Date(m.date) - new Date(kDt)) / 864e5)) }); kD = nk; kDt = m.date; }
        }
      }
    }
    const today = new Date().toISOString().slice(0, 10);
    if (kS) thS.push({ pid: kS, start: kSt, end: null, days: Math.max(1, Math.floor((new Date(today) - new Date(kSt)) / 864e5)), isCurrent: true });
    if (kD) thD.push({ pid: kD, start: kDt, end: null, days: Math.max(1, Math.floor((new Date(today) - new Date(kDt)) / 864e5)), isCurrent: true });
    const dAt1S = {}, dAt1D = {}, mRgS = {}, mRgD = {}, nRgS = {}, nRgD = {};
    for (const pid of pids) { dAt1S[pid] = 0; dAt1D[pid] = 0; mRgS[pid] = 0; mRgD[pid] = 0; nRgS[pid] = 0; nRgD[pid] = 0; }
    for (const r of thS) { dAt1S[r.pid] += r.days; nRgS[r.pid]++; mRgS[r.pid] = Math.max(mRgS[r.pid], r.days); }
    for (const r of thD) { dAt1D[r.pid] += r.days; nRgD[r.pid]++; mRgD[r.pid] = Math.max(mRgD[r.pid], r.days); }
    const bestMG = {};
    for (const pid of pids) { let b = { val: 0, mo: null }; for (const [mo, v] of Object.entries(monthG[pid])) { if (v > b.val) b = { val: v, mo }; } bestMG[pid] = b; }
    return { eS, eD, pkS, pkD, lsS, lsD, maxLStr, nilW, bo3W, bo5W, swptN, upS, upD, upCnt, sos, mGn, mLs, monthG, bestMG, thS, thD, dAt1S, dAt1D, mRgS, mRgD, nRgS, nRgD, pids, strS, strD };
  }

  function _emptySC(pids) {
    const o = {}; for (const p of pids || []) o[p] = 0;
    const e = {}, pe = {}; for (const p of pids || []) { e[p] = 1000; pe[p] = { elo: 1000, date: null }; }
    const ls = {}; for (const p of pids || []) ls[p] = { len: 0, end: null };
    return { eS: e, eD: { ...e }, pkS: pe, pkD: { ...pe }, lsS: ls, lsD: { ...ls }, maxLStr: { ...ls }, nilW: { ...o }, bo3W: { ...o }, bo5W: { ...o }, swptN: { ...o }, upS: {}, upD: {}, upCnt: { ...o }, sos: {}, mGn: {}, mLs: {}, monthG: {}, bestMG: {}, thS: [], thD: [], dAt1S: { ...o }, dAt1D: { ...o }, mRgS: { ...o }, mRgD: { ...o }, nRgS: { ...o }, nRgD: { ...o }, pids: pids || [], strS: { ...o }, strD: { ...o } };
  }

  /* ════ HALL OF FAME ════ */
  function renderHoF() {
    const sc = SC(), ps = S.data.players, grid = document.getElementById('hofGrid');
    if (!grid) return;
    if (!ps.length) { grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><div class="empty-ico">🏆</div><p class="empty-txt">Record matches to build the Hall of Fame.</p></div>'; return; }
    const hof = (ico, lbl, valFn, dispFn, dateFn) => {
      const vs = ps.map((p) => ({ p, v: valFn(p) }));
      const mx = Math.max(...vs.map((x) => x.v));
      if (mx <= 0) return `<div class="hof-card"><div class="hof-ico">${ico}</div><div class="hof-lbl">${lbl}</div><div class="hof-none">No record yet</div></div>`;
      const ws = vs.filter((x) => x.v === mx);
      const nm = ws.map((x) => esc(x.p.name)).join(' &amp; ');
      const dt = dateFn ? dateFn(ws[0].p) : '';
      return `<div class="hof-card"><div class="hof-ico">${ico}</div><div class="hof-lbl">${lbl}</div><div class="hof-name">${nm}</div><div class="hof-val">${dispFn(ws[0].p)}</div>${dt ? `<div class="hof-date">📅 ${dt}</div>` : ''}</div>`;
    };
    grid.innerHTML = [
      hof('🏆', 'Highest Singles ELO', (p) => sc.pkS[p.id]?.elo || 1000, (p) => `${sc.pkS[p.id]?.elo || 1000}`, (p) => sc.pkS[p.id]?.date),
      hof('🎾', 'Highest Doubles ELO', (p) => sc.pkD[p.id]?.elo || 1000, (p) => `${sc.pkD[p.id]?.elo || 1000}`, (p) => sc.pkD[p.id]?.date),
      hof('🔥', 'Longest Singles Streak', (p) => sc.lsS[p.id]?.len || 0, (p) => `${sc.lsS[p.id]?.len || 0} wins`, (p) => sc.lsS[p.id]?.end),
      hof('🔥', 'Longest Doubles Streak', (p) => sc.lsD[p.id]?.len || 0, (p) => `${sc.lsD[p.id]?.len || 0} wins`, (p) => sc.lsD[p.id]?.end),
      hof('🐶', 'Biggest Singles Upset', (p) => sc.upS[p.id]?.gap || 0, (p) => (sc.upS[p.id] ? `+${Math.round(sc.upS[p.id].gap)} gap` : '—'), (p) => sc.upS[p.id]?.date),
      hof('🐶', 'Biggest Doubles Upset', (p) => sc.upD[p.id]?.gap || 0, (p) => (sc.upD[p.id] ? `+${Math.round(sc.upD[p.id].gap)} gap` : '—'), (p) => sc.upD[p.id]?.date),
      hof('💀', 'Most 7-0 Games Won', (p) => sc.nilW[p.id] || 0, (p) => `${sc.nilW[p.id] || 0} games`, null),
      hof('⚡', 'Most BO3 Sweeps', (p) => sc.bo3W[p.id] || 0, (p) => `${sc.bo3W[p.id] || 0} sweeps`, null),
      hof('👑', 'Most BO5 Sweeps', (p) => sc.bo5W[p.id] || 0, (p) => `${sc.bo5W[p.id] || 0} sweeps`, null),
      hof('🏅', 'Most Career Wins', (p) => getPlayerStats(p).wins, (p) => `${getPlayerStats(p).wins} wins`, null),
      hof('📅', 'Most Days at #1', (p) => sc.dAt1S[p.id] || 0, (p) => `${sc.dAt1S[p.id] || 0} days`, null),
      hof('👑', 'Longest Single Reign', (p) => sc.mRgS[p.id] || 0, (p) => `${sc.mRgS[p.id] || 0} days`, null),
      hof('📈', 'Best Monthly ELO Gain', (p) => sc.bestMG[p.id]?.val || 0, (p) => (sc.bestMG[p.id]?.val ? `+${sc.bestMG[p.id].val} (${sc.bestMG[p.id].mo})` : '—'), null),
      hof('⚡', 'Best Single-Match Gain', (p) => sc.mGn[p.id]?.val || 0, (p) => (sc.mGn[p.id]?.val ? `+${sc.mGn[p.id].val} ELO` : '—'), (p) => sc.mGn[p.id]?.date),
      hof('🤝', 'Most Doubles Reigns', (p) => sc.nRgD[p.id] || 0, (p) => `${sc.nRgD[p.id] || 0} reigns`, null),
      hof('🎯', 'Most Upset Wins', (p) => sc.upCnt[p.id] || 0, (p) => `${sc.upCnt[p.id] || 0} upsets`, null),
      hof('🏅', 'Most Tournament Wins', (p) => p.tournament_wins || 0, (p) => `${p.tournament_wins || 0} title${(p.tournament_wins || 0) !== 1 ? 's' : ''}`, null),
    ].join('');
  }

  /* ════ KING'S THRONE ════ */
  function renderThrone() {
    const sc = SC(), ps = S.data.players, wrap = document.getElementById('throneWrap');
    if (!wrap) return;
    if (!sc.thS.length && !sc.thD.length) { wrap.innerHTML = '<div class="empty"><div class="empty-ico">👑</div><p class="empty-txt">Play matches to build throne history.</p></div>'; return; }
    const colorMap = {}; ps.forEach((p, i) => (colorMap[p.id] = TH_COLORS[i % TH_COLORS.length]));
    const throneSection = (reigns, typeLabel, dat1, mRg, nRg) => {
      if (!reigns.length) return '';
      const total = reigns.reduce((s, r) => s + r.days, 0);
      const segs = reigns
        .map((r) => {
          const pct = (r.days / total) * 100; const nm = getP(r.pid)?.name || '?'; const c = colorMap[r.pid] || '#888';
          return `<div class="throne-seg" style="width:${pct.toFixed(2)}%;background:${c}" title="${nm}: ${r.days} days (${r.start}${r.end ? ' → ' + r.end : '→ now'})">${pct > 8 ? nm.slice(0, 8) : ''}</div>`;
        })
        .join('');
      const legPids = [...new Set(reigns.map((r) => r.pid))];
      const legend = legPids.map((pid) => `<div class="th-leg"><div class="th-dot" style="background:${colorMap[pid] || '#888'}"></div>${esc(getP(pid)?.name || '?')}</div>`).join('');
      const rowsData = ps.map((p) => ({ p, days: dat1[p.id] || 0, reigns: nRg[p.id] || 0, max: mRg[p.id] || 0 })).filter((x) => x.days > 0).sort((a, b) => b.days - a.days);
      const curr = reigns.find((r) => r.isCurrent);
      let tbl = '<div class="tbl-wrap" style="margin:12px 0"><table><thead><tr><th>#</th><th>Player</th><th>Total Days</th><th>Reigns</th><th>Longest Reign</th><th>Status</th></tr></thead><tbody>';
      rowsData.forEach((x, i) => {
        const isCurr = curr && curr.pid === x.p.id;
        const rc = i === 0 ? 'r1' : i === 1 ? 'r2' : i === 2 ? 'r3' : '';
        tbl += `<tr><td class="rank-c ${rc}">${i + 1}${i === 0 ? ' 👑' : ''}</td><td style="font-weight:700">${nameLink(x.p.id, x.p.name)}</td><td><strong>${x.days}</strong></td><td>${x.reigns}</td><td>${x.max}d</td><td>${isCurr ? '<span class="badge b-bo3">👑 Reigning</span>' : '<span class="badge b-s1">Past</span>'}</td></tr>`;
      });
      tbl += '</tbody></table></div>';
      return `<div style="margin-bottom:20px"><h3 style="font-weight:800;font-size:.92rem;margin-bottom:10px">${typeLabel}</h3>${tbl}<div class="throne-tl">${segs}</div><div class="throne-legend">${legend}</div></div>`;
    };
    wrap.innerHTML = throneSection(sc.thS, '👑 Singles Throne History', sc.dAt1S, sc.mRgS, sc.nRgS) + throneSection(sc.thD, '🎾 Doubles Throne History', sc.dAt1D, sc.mRgD, sc.nRgD);
  }

  /* ════ GOAT SCORE ════ */
  function renderGOAT() {
    const sc = SC(), ps = S.data.players, wrap = document.getElementById('goatWrap');
    if (!wrap) return;
    if (!ps.length) { wrap.innerHTML = '<div class="empty"><div class="empty-ico">🐐</div><p class="empty-txt">No players yet.</p></div>'; return; }
    const mx = (arr, fn) => Math.max(...arr.map(fn), 1);
    const mxPk = mx(ps, (p) => Math.max((sc.pkS[p.id]?.elo || 1000) - 1000, (sc.pkD[p.id]?.elo || 1000) - 1000));
    const mxD = mx(ps, (p) => sc.dAt1S[p.id] || 0);
    const mxMp = mx(ps, (p) => getPlayerStats(p).matches_played);
    const mxUp = mx(ps, (p) => sc.upCnt[p.id] || 0);
    const mxSt = mx(ps, (p) => Math.max(sc.lsS[p.id]?.len || 0, sc.lsD[p.id]?.len || 0));
    const mxSos = mx(ps, (p) => Math.max((sc.sos[p.id]?.n || 0) > 0 ? sc.sos[p.id].sum / sc.sos[p.id].n : 1000, 1000)) - 1000;
    const scores = ps
      .map((p) => {
        const stats = getPlayerStats(p);
        const pkD = (Math.max((sc.pkS[p.id]?.elo || 1000) - 1000, (sc.pkD[p.id]?.elo || 1000) - 1000) / mxPk) * 25;
        const d1D = ((sc.dAt1S[p.id] || 0) / mxD) * 20;
        const wrD = (stats.matches_played > 0 ? stats.wins / stats.matches_played : 0) * 15;
        const acD = (stats.matches_played / mxMp) * 15;
        const upD = ((sc.upCnt[p.id] || 0) / mxUp) * 10;
        const stD = (Math.max(sc.lsS[p.id]?.len || 0, sc.lsD[p.id]?.len || 0) / mxSt) * 10;
        const sosAvg = sc.sos[p.id]?.n > 0 ? sc.sos[p.id].sum / sc.sos[p.id].n : 1000;
        const soD = mxSos > 0 ? (Math.max(sosAvg - 1000, 0) / mxSos) * 5 : 0;
        const tot = Math.min(pkD + d1D + wrD + acD + upD + stD + soD, 100);
        return { p, stats, tot: Math.round(tot * 10) / 10, pkD, d1D, wrD, acD, upD, stD, soD };
      })
      .sort((a, b) => b.tot - a.tot);

    let html = `<div class="tbl-wrap" style="margin-bottom:16px"><table><thead><tr><th>#</th><th>Player</th><th>GOAT Score</th><th>Peak ELO</th><th>Days #1</th><th>Win %</th><th>Upsets</th><th>Best Streak</th></tr></thead><tbody>`;
    scores.forEach((g, i) => {
      const rc = i === 0 ? 'r1' : i === 1 ? 'r2' : i === 2 ? 'r3' : '';
      const medal = i === 0 ? ' 🐐' : i === 1 ? ' 🥈' : i === 2 ? ' 🥉' : '';
      html += `<tr style="cursor:pointer" onclick="window._goatBk('${g.p.id}')">
        <td class="rank-c ${rc}">${i + 1}${medal}</td>
        <td style="font-weight:700">${nameLink(g.p.id, g.p.name)}</td>
        <td><span class="goat-big">${g.tot.toFixed(1)}</span><span style="font-size:.65rem;color:var(--txt3)">/100</span></td>
        <td class="elo-c">${Math.max(sc.pkS[g.p.id]?.elo || 1000, sc.pkD[g.p.id]?.elo || 1000)}</td>
        <td>${sc.dAt1S[g.p.id] || 0}d</td>
        <td class="${g.stats.matches_played > 0 && g.stats.wins / g.stats.matches_played >= 0.6 ? 'wr-hi' : g.stats.matches_played > 0 && g.stats.wins / g.stats.matches_played >= 0.4 ? 'wr-md' : 'wr-lo'}">${g.stats.matches_played > 0 ? Math.round((g.stats.wins / g.stats.matches_played) * 100) : 0}%</td>
        <td>${sc.upCnt[g.p.id] || 0}</td>
        <td>${Math.max(sc.lsS[g.p.id]?.len || 0, sc.lsD[g.p.id]?.len || 0)}</td>
      </tr>`;
    });
    html += '</tbody></table></div><div id="goatBkWrap"></div>';
    wrap.innerHTML = html;
    if (scores.length) window._goatBk(scores[0].p.id);
  }

  window._goatBk = function (pid) {
    const sc = SC(), ps = S.data.players;
    const g = ps.find((p) => p.id === pid); if (!g) return;
    const mx = (arr, fn) => Math.max(...arr.map(fn), 1);
    const mxPk = mx(ps, (p) => Math.max((sc.pkS[p.id]?.elo || 1000) - 1000, (sc.pkD[p.id]?.elo || 1000) - 1000));
    const mxD = mx(ps, (p) => sc.dAt1S[p.id] || 0);
    const mxMp = mx(ps, (p) => getPlayerStats(p).matches_played);
    const mxUp = mx(ps, (p) => sc.upCnt[p.id] || 0);
    const mxSt = mx(ps, (p) => Math.max(sc.lsS[p.id]?.len || 0, sc.lsD[p.id]?.len || 0));
    const mxSos = mx(ps, (p) => Math.max((sc.sos[p.id]?.n || 0) > 0 ? sc.sos[p.id].sum / sc.sos[p.id].n : 1000, 1000)) - 1000;
    const pkD = (Math.max((sc.pkS[pid]?.elo || 1000) - 1000, (sc.pkD[pid]?.elo || 1000) - 1000) / mxPk) * 25;
    const d1D = ((sc.dAt1S[pid] || 0) / mxD) * 20;
    const stats = getPlayerStats(g);
    const wrD = (stats.matches_played > 0 ? stats.wins / stats.matches_played : 0) * 15;
    const acD = (stats.matches_played / mxMp) * 15;
    const upD = ((sc.upCnt[pid] || 0) / mxUp) * 10;
    const stD = (Math.max(sc.lsS[pid]?.len || 0, sc.lsD[pid]?.len || 0) / mxSt) * 10;
    const sosAvg = sc.sos[pid]?.n > 0 ? sc.sos[pid].sum / sc.sos[pid].n : 1000;
    const soD = mxSos > 0 ? (Math.max(sosAvg - 1000, 0) / mxSos) * 5 : 0;
    const row = (lbl, val, max, col) => `<div class="gbr"><div class="gbr-hdr"><span class="gbr-lbl">${lbl}</span><span class="gbr-pct">${val.toFixed(1)}/${max}</span></div><div class="gbr-bg"><div class="gbr-f" style="width:${((val / max) * 100).toFixed(1)}%;background:${col}"></div></div></div>`;
    const bkWrap = document.getElementById('goatBkWrap');
    if (bkWrap) {
      bkWrap.innerHTML = `<div class="goat-bkdn"><div class="card-title">📊 ${esc(g.name)} — GOAT Score Breakdown</div>
        ${row('Peak ELO (25pts)', pkD, 25, '#d4a017')}
        ${row('Days at #1 (20pts)', d1D, 20, '#2563eb')}
        ${row('Win Rate (15pts)', wrD, 15, '#15803d')}
        ${row('Activity / Matches (15pts)', acD, 15, '#0891b2')}
        ${row('Upset Wins (10pts)', upD, 10, '#7c3aed')}
        ${row('Best Streak (10pts)', stD, 10, '#e03d2b')}
        ${row('Strength of Schedule (5pts)', soD, 5, '#d97706')}
      </div>`;
    }
  };

  /* ════ RIVALRIES / ROAD #1 / PROB / STREAKS / MILESTONES / SIMILARITY / MOMENTUM / CONSISTENCY / FORMATS ════ */
  function renderRivals() {
    const el = document.getElementById('an-rivals'), ps = S.data.players;
    if (!el) return;
    if (ps.length < 2) { el.innerHTML = '<div class="empty"><div class="empty-ico">👑</div><p class="empty-txt">Need at least 2 players to build rivalries.</p></div>'; return; }
    const MIN_MATCHES = 3, OWN_THRESHOLD = 0.65;
    const computeH2HLocal = (type) => {
      const h = {}; for (const a of ps) { h[a.id] = {}; for (const b of ps) if (a.id !== b.id) h[a.id][b.id] = { w: 0, l: 0 }; }
      for (const m of confirmedMatches()) {
        if (type && m.type !== type) continue;
        const wT = m.winner === 'a' ? m.team_a : m.team_b, lT = m.winner === 'a' ? m.team_b : m.team_a;
        for (const wp of wT) for (const lp of lT) { if (h[wp]?.[lp]) h[wp][lp].w++; if (h[lp]?.[wp]) h[lp][wp].l++; }
      }
      return h;
    };
    const buildCards = (h2h, typeLabel) =>
      ps
        .map((a) => {
          const rels = ps
            .filter((b) => b.id !== a.id)
            .map((b) => {
              const r = h2h[a.id]?.[b.id] || { w: 0, l: 0 }; const tot = r.w + r.l;
              if (tot < MIN_MATCHES) return null;
              const wr = r.w / tot;
              const chip = wr >= OWN_THRESHOLD ? `<span class="rchip rchip-owns">⚔ Owns</span>` : wr <= 1 - OWN_THRESHOLD ? `<span class="rchip rchip-nem">☠ Nemesis</span>` : Math.abs(r.w - r.l) <= 1 ? `<span class="rchip rchip-riv">🤜 Rival</span>` : `<span class="rchip rchip-adv">📈 Edge</span>`;
              return { b, r, tot, wr, chip };
            })
            .filter(Boolean);
          if (!rels.length) return '';
          const items = rels.sort((x, y) => Math.abs(y.wr - 0.5) - Math.abs(x.wr - 0.5)).slice(0, 4).map(({ b, r, chip }) => `<div class="rival-item"><span>${nameLink(b.id, b.name)}</span><span style="display:flex;gap:6px;align-items:center"><span style="font-size:.73rem;font-family:var(--mono);color:var(--txt2)">${r.w}–${r.l}</span>${chip}</span></div>`).join('');
          return `<div class="rival-card"><div class="rival-head">${nameLink(a.id, a.name)} <span style="font-size:.68rem;font-weight:500;color:var(--txt3)">${typeLabel}</span></div>${items}</div>`;
        })
        .filter(Boolean)
        .join('');
    const sCards = buildCards(computeH2HLocal('singles'), 'Singles'), dCards = buildCards(computeH2HLocal('doubles'), 'Doubles');
    el.innerHTML = `<p style="font-size:.76rem;color:var(--txt2);margin-bottom:12px">Relationships with 3+ matches shown. <strong>Owns</strong> = 65%+ win rate. <strong>Nemesis</strong> = lost 65%+ of the time. <strong>Rival</strong> = near-even record.</p>
      ${sCards ? `<div class="slabel">Singles Rivalries</div><div class="rival-grid">${sCards}</div>` : '<p style="color:var(--txt3);font-size:.8rem">No singles rivalries yet (need 3+ head-to-head matches).</p>'}
      ${dCards ? `<div class="slabel" style="margin-top:18px">Doubles Rivalries</div><div class="rival-grid">${dCards}</div>` : ''}`;
  }

  function renderRoad() {
    const el = document.getElementById('an-road'), ps = S.data.players;
    if (!el) return;
    if (!ps.length) { el.innerHTML = '<div class="empty"><div class="empty-ico">🚀</div><p class="empty-txt">Add players first.</p></div>'; return; }
    const renderForType = (type) => {
      const sorted = [...ps].sort((a, b) => getPElo(b, type) - getPElo(a, type));
      const top = sorted[0], topElo = getPElo(top, type);
      const getAvgGain = (pid) => {
        const wins = confirmedMatches().filter((m) => m.type === type && [...(m.winner === 'a' ? m.team_a : m.team_b)].includes(pid));
        const gains = wins.map((m) => m.elo_changes?.[pid] || 0).filter((v) => v > 0);
        return gains.length ? gains.reduce((s, v) => s + v, 0) / gains.length : 16;
      };
      return sorted
        .map((p) => {
          const pElo = getPElo(p, type); const gap = topElo - pElo; const isKing = p.id === top.id;
          const avgGain = getAvgGain(p.id);
          const winsNeeded = isKing ? 0 : Math.ceil(gap / avgGain);
          const optimistic = isKing ? 0 : Math.ceil(gap / (avgGain * 1.5));
          return `<div class="road-card${isKing ? ' is-king' : ''}">
            <div class="road-header"><span class="road-name">${isKing ? '👑 ' : ''} ${nameLink(p.id, p.name)}</span><span class="road-elo" style="color:${type === 'doubles' ? 'var(--blue)' : 'var(--court-mid)'}">${pElo} ELO</span></div>
            ${isKing ? `<div style="color:var(--court-mid);font-weight:700;font-size:.85rem">🏆 Defending the Throne — ${esc(top.name)} is currently #1 in ${type}. Stay sharp!</div>` : `<div><div class="road-gap">-${gap}</div><div style="font-size:.7rem;color:var(--txt3);margin-bottom:7px">ELO gap to #1 (${esc(top.name)})</div><div class="road-stats"><div class="road-stat">Avg gain/win: <strong>${avgGain.toFixed(1)}</strong></div><div class="road-stat">Realistic wins needed: <strong>~${winsNeeded}</strong></div><div class="road-stat">Optimistic: <strong>~${optimistic}</strong></div></div></div>`}
          </div>`;
        })
        .join('');
    };
    el.innerHTML = `<div class="slabel">Singles — Road to #1</div>${renderForType('singles')}<div class="slabel" style="margin-top:14px">Doubles — Road to #1</div>${renderForType('doubles')}`;
  }

  function renderProb() {
    const el = document.getElementById('an-prob'), ps = S.data.players;
    if (!el) return;
    if (ps.length < 2) { el.innerHTML = '<div class="empty"><div class="empty-ico">📊</div><p class="empty-txt">Need 2+ players.</p></div>'; return; }
    const probColor = (p) => (p >= 0.9 ? '#14532d' : p >= 0.7 ? '#15803d' : p >= 0.55 ? '#65a30d' : p >= 0.45 ? '#78716c' : p >= 0.3 ? '#b45309' : p >= 0.1 ? '#dc2626' : '#991b1b');
    const bgColor = (p) => (p >= 0.9 ? '#dcfce7' : p >= 0.7 ? '#f0fdf4' : p >= 0.55 ? '#fafff4' : p >= 0.45 ? '#f5f5f4' : p >= 0.3 ? '#fff7ed' : p >= 0.1 ? '#fef2f2' : '#fee2e2');
    const probTbl = (type) => {
      let t = `<div class="prob-outer"><table class="prob-t"><thead><tr><th>↓ vs →</th>${ps.map((p) => `<th>${esc(p.name)}</th>`).join('')}</tr></thead><tbody>`;
      for (const a of ps) {
        t += `<tr><th style="text-align:left">${esc(a.name)}</th>`;
        for (const b of ps) {
          if (a.id === b.id) { t += `<td class="prob-self">—</td>`; continue; }
          const eA = getPElo(a, type), eB = getPElo(b, type);
          const p = 1 / (1 + Math.pow(10, (eB - eA) / 400));
          t += `<td style="background:${bgColor(p)};color:${probColor(p)}">${Math.round(p * 100)}%</td>`;
        }
        t += '</tr>';
      }
      t += '</tbody></table></div>';
      return t;
    };
    el.innerHTML = `<p style="font-size:.76rem;color:var(--txt2);margin-bottom:10px">Expected win probability based on current ELO using the standard ELO formula.</p>
      <div class="slabel">Singles Win Probability</div>${probTbl('singles')}
      <div class="slabel" style="margin-top:14px">Doubles Win Probability</div>${probTbl('doubles')}`;
  }

  function renderStreaks() {
    const el = document.getElementById('an-streaks'), sc = SC(), ps = S.data.players;
    if (!el) return;
    if (!ps.length) { el.innerHTML = '<div class="empty"><div class="empty-ico">🔥</div><p class="empty-txt">No players yet.</p></div>'; return; }
    const allTimeS = [...ps].map((p) => ({ p, len: sc.lsS[p.id]?.len || 0, type: 'Singles' }));
    const allTimeD = [...ps].map((p) => ({ p, len: sc.lsD[p.id]?.len || 0, type: 'Doubles' }));
    const topAll = [...allTimeS, ...allTimeD].sort((a, b) => b.len - a.len).slice(0, 5);
    const topRecord = topAll[0]?.len || 0;
    const activeAll = [
      ...ps.map((p) => ({ p, cur: calcStreak(p.id, 'singles'), type: 'Singles' })).filter((x) => x.cur > 0),
      ...ps.map((p) => ({ p, cur: calcStreak(p.id, 'doubles'), type: 'Doubles' })).filter((x) => x.cur > 0),
    ].sort((a, b) => b.cur - a.cur);
    const swRow = (name, len, cur, type) => {
      const fromRecord = topRecord - cur;
      const alert = fromRecord === 0 ? '🏆 Tying the all-time record!' : fromRecord === 1 ? '🔥 ONE WIN from the all-time record!' : fromRecord <= 3 ? `🎯 ${fromRecord} wins from the record` : '';
      return `<div class="sw-row"><div class="sw-num">${cur}</div><div><div style="font-weight:700">${esc(name)} <span class="badge ${type === 'Singles' ? 'b-sgl' : 'b-dbl'}" style="font-size:.6rem">${type}</span></div><div style="font-size:.72rem;color:var(--txt2)">Active streak — all-time best: ${len}</div>${alert ? `<div class="sw-alert">${alert}</div>` : ''}</div></div>`;
    };
    const histRow = (name, len, type) => `<div class="sw-row"><div class="sw-num" style="background:var(--bg);color:var(--txt2);border-color:var(--bdr)">${len}</div><div style="font-weight:600">${esc(name)} <span class="badge ${type === 'Singles' ? 'b-sgl' : 'b-dbl'}" style="font-size:.6rem">${type}</span></div></div>`;
    el.innerHTML = `<div class="card"><div class="card-title">🔥 Active Streaks</div>${activeAll.length ? activeAll.map((x) => swRow(x.p.name, Math.max(sc.lsS[x.p.id]?.len || 0, sc.lsD[x.p.id]?.len || 0), x.cur, x.type)).join('') : '<p style="color:var(--txt3);font-size:.8rem">No active winning streaks right now.</p>'}</div>
      <div class="card"><div class="card-title">🏆 All-Time Streak Records</div>${topAll.filter((x) => x.len > 0).map((x) => histRow(x.p.name, x.len, x.type)).join('') || '<p style="color:var(--txt3)">No streak history yet.</p>'}</div>`;
  }

  function renderMilestones() {
    const el = document.getElementById('an-milestones'), sc = SC(), ps = S.data.players;
    if (!el) return;
    if (!ps.length) { el.innerHTML = '<div class="empty"><div class="empty-ico">🎯</div><p class="empty-txt">No players yet.</p></div>'; return; }
    const peakOf = (p) => Math.max(sc.pkS[p.id]?.elo || 1000, sc.pkD[p.id]?.elo || 1000, getPElo(p, 'singles'), getPElo(p, 'doubles'));
    const curOf = (p) => Math.max(getPElo(p, 'singles'), getPElo(p, 'doubles'));
    let html = '<div class="card"><div class="card-title">🎯 ELO Milestones</div><p style="font-size:.75rem;color:var(--txt2);margin-bottom:14px">Based on <em>peak</em> ELO ever. Achieved milestones remain permanent.</p>';
    for (const p of [...ps].sort((a, b) => peakOf(b) - peakOf(a))) {
      const peak = peakOf(p), cur = curOf(p);
      const achieved = MS_THRESHOLDS.filter((m) => peak >= m);
      const next = MS_THRESHOLDS.find((m) => peak < m);
      const prev = achieved.length ? achieved[achieved.length - 1] : 1000;
      const pct = next ? Math.min(100, Math.round(((cur - prev) / (next - prev)) * 100)) : 100;
      const tags = MS_THRESHOLDS.map((m) => (peak >= m ? `<span class="msb msb-done">${m}</span>` : m === next ? `<span class="msb msb-next">${m}</span>` : `<span class="msb msb-lock">${m}</span>`)).join('');
      html += `<div class="ms-row"><div class="ms-name">${nameLink(p.id, p.name)}</div><div><div class="ms-bar-bg"><div class="ms-fill" style="width:${pct}%"></div></div><div style="font-size:.64rem;color:var(--txt3);margin-top:3px">Peak ${peak}${next ? ` → next: ${next}` : '  🏆 Max milestone reached!'}</div></div><div class="ms-tags">${tags}</div></div>`;
    }
    html += '</div>'; el.innerHTML = html;
  }

  function renderSimilarity() {
    const el = document.getElementById('an-similar'), sc = SC(), ps = S.data.players;
    if (!el) return;
    if (ps.length < 2) { el.innerHTML = '<div class="empty"><div class="empty-ico">🧬</div><p class="empty-txt">Need 2+ players for similarity analysis.</p></div>'; return; }
    const norm = (v, mn, mx) => (mx > mn ? (v - mn) / (mx - mn) : 0);
    const feat = (p) => {
      const stats = getPlayerStats(p);
      const singles = ELO.getTypeStats(p, 'singles', S.activeSport);
      return [
        getPElo(p, 'singles'), getPElo(p, 'doubles'),
        stats.matches_played > 0 ? stats.wins / stats.matches_played : 0,
        stats.matches_played > 0 ? singles.played / stats.matches_played : 0.5,
        stats.wins > 0 ? (sc.upCnt[p.id] || 0) / stats.wins : 0,
        Math.max(sc.lsS[p.id]?.len || 0, sc.lsD[p.id]?.len || 0) / 10,
        sc.sos[p.id]?.n > 0 ? sc.sos[p.id].sum / sc.sos[p.id].n / 1200 : 0,
      ];
    };
    const feats = ps.map((p) => feat(p));
    const numF = feats[0].length;
    const mns = Array.from({ length: numF }, (_, i) => Math.min(...feats.map((f) => f[i])));
    const mxs = Array.from({ length: numF }, (_, i) => Math.max(...feats.map((f) => f[i])));
    const normed = feats.map((f) => f.map((v, i) => norm(v, mns[i], mxs[i])));
    const dist = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s / a.length); };
    const fnames = ['Singles ELO', 'Doubles ELO', 'Win Rate', 'Singles Focus', 'Upset Freq', 'Streak Tendency', 'Opponent Strength'];
    let html = '<div class="card"><div class="card-title">🧬 Player Similarity</div><p style="font-size:.75rem;color:var(--txt2);margin-bottom:14px">Based on 7 metrics: ELO ratings, win rate, singles/doubles split, upset frequency, streak tendency, and opponent strength.</p>';
    for (let i = 0; i < ps.length; i++) {
      const dists = ps.map((b, j) => ({ b, j, d: i === j ? Infinity : dist(normed[i], normed[j]) })).sort((a, b) => a.d - b.d).slice(0, 3);
      const rows = dists
        .map(({ b, d }) => {
          const sim = Math.round((1 - Math.min(d, 1)) * 100);
          const diff = normed[i].map((v, k) => ({ f: fnames[k], delta: Math.abs(v - normed[dists[0].j][k]) })).sort((a, b) => a.delta - b.delta).slice(0, 2).map((x) => x.f);
          return `<div class="sim-row"><div><div style="font-weight:700;font-size:.85rem">${nameLink(b.id, b.name)}</div><div class="sim-why">Most alike in: ${diff.join(', ')}</div></div><div class="sim-pct">${sim}%</div></div>`;
        })
        .join('');
      html += `<div style="margin-bottom:14px"><div style="font-weight:800;font-size:.87rem;margin-bottom:7px;padding-bottom:5px;border-bottom:1px solid var(--bdr-dim)">${nameLink(ps[i].id, ps[i].name)}</div>${rows}</div>`;
    }
    html += '</div>'; el.innerHTML = html;
  }

  function computeMomentum(pid, type) {
    const changes = confirmedMatches().filter((m) => m.type === type && m.elo_changes?.[pid] !== undefined).map((m) => m.elo_changes[pid]);
    if (changes.length < 3) return null;
    const recent = changes.slice(-5);
    const recentSum = recent.reduce((s, v) => s + v, 0);
    const recentAvg = recentSum / recent.length;
    const overallAvg = changes.reduce((s, v) => s + v, 0) / changes.length;
    return { recentSum, recentAvg, overallAvg, diff: recentAvg - overallAvg, n: changes.length, recentN: recent.length };
  }

  function momentumBadge(recentSum) {
    if (recentSum >= 15) return '<span class="badge" style="background:#fee2e2;color:#991b1b">🔥 Hot Streak</span>';
    if (recentSum <= -15) return '<span class="badge" style="background:#dbeafe;color:#1e40af">🧊 Cold Spell</span>';
    if (recentSum > 0) return '<span class="badge b-bo3">📈 Trending Up</span>';
    if (recentSum < 0) return '<span class="badge b-s1">📉 Trending Down</span>';
    return '<span class="badge b-s1">➡️ Steady</span>';
  }

  function momentumTable(type) {
    const ps = S.data.players;
    const rows = ps.map((p) => ({ p, m: computeMomentum(p.id, type) })).filter((x) => x.m).sort((a, b) => b.m.recentSum - a.m.recentSum);
    if (!rows.length) return `<p style="color:var(--txt3);font-size:.8rem">Not enough ${type} matches yet (need 3+ per player).</p>`;
    let html = '<div class="tbl-wrap"><table><thead><tr><th>Player</th><th>Last 5 ELO Δ</th><th>Recent Avg</th><th>Career Avg</th><th>Trend</th></tr></thead><tbody>';
    for (const { p, m } of rows) {
      html += `<tr><td style="font-weight:700">${nameLink(p.id, p.name)}</td>
        <td class="${m.recentSum > 0 ? 'elo-pos' : m.recentSum < 0 ? 'elo-neg' : ''}" style="font-family:var(--mono);font-weight:800">${m.recentSum > 0 ? '+' : ''}${m.recentSum} <span style="font-size:.63rem;color:var(--txt3);font-weight:500">(${m.recentN}m)</span></td>
        <td style="font-family:var(--mono)">${m.recentAvg > 0 ? '+' : ''}${m.recentAvg.toFixed(1)}</td>
        <td style="font-family:var(--mono);color:var(--txt3)">${m.overallAvg > 0 ? '+' : ''}${m.overallAvg.toFixed(1)}</td>
        <td>${momentumBadge(m.recentSum)}</td></tr>`;
    }
    html += '</tbody></table></div>';
    return html;
  }

  function renderMomentum() {
    const el = document.getElementById('an-momentum'), ps = S.data.players;
    if (!el) return;
    if (!ps.length) { el.innerHTML = '<div class="empty"><div class="empty-ico">📈</div><p class="empty-txt">No players yet.</p></div>'; return; }
    el.innerHTML = `<div class="card"><div class="card-title">📈 Momentum — Singles</div><p style="font-size:.76rem;color:var(--txt2);margin-bottom:10px">Last 5 matches vs career average. <strong>Hot Streak</strong> = +15 ELO over last 5; <strong>Cold Spell</strong> = -15.</p>${momentumTable('singles')}</div>
      <div class="card"><div class="card-title">📈 Momentum — Doubles</div>${momentumTable('doubles')}</div>`;
  }

  function calcConsistency(pid, type = null) {
    const changes = [];
    for (const m of confirmedMatches()) {
      if (type && m.type !== type) continue;
      const ch = m.elo_changes?.[pid];
      if (ch !== undefined) changes.push(ch);
    }
    if (changes.length < 4) return { score: null, label: 'N/A', cls: 'cons-na', count: changes.length };
    const mean = changes.reduce((s, v) => s + v, 0) / changes.length;
    const variance = changes.reduce((s, v) => s + (v - mean) ** 2, 0) / changes.length;
    const sd = Math.sqrt(variance);
    const score = Math.max(0, Math.min(100, Math.round(100 - sd * 2.2)));
    const label = score >= 70 ? 'Highly Consistent' : score >= 40 ? 'Moderate' : 'Volatile';
    const cls = score >= 70 ? 'cons-hi' : score >= 40 ? 'cons-md' : 'cons-lo';
    return { score, label, cls, count: changes.length, sd: Math.round(sd * 10) / 10 };
  }

  function consBadge(pid, type, lbl) {
    const c = calcConsistency(pid, type);
    if (c.score === null) return `<span class="cons-badge cons-na">${lbl}: N/A <span style="opacity:.7">(${c.count}/4 matches)</span></span>`;
    return `<span class="cons-badge ${c.cls}" title="Std. dev of ELO swings: ±${c.sd}">${lbl}: ${c.label} (${c.score}/100)</span>`;
  }

  function consCell(c) {
    if (c.score === null) return `<span class="cons-badge cons-na">N/A <span style="opacity:.7">(${c.count}/4)</span></span>`;
    return `<span class="cons-badge ${c.cls}">${c.score} <span style="opacity:.75;font-weight:500">— ${c.label}</span></span>`;
  }

  function renderConsistencyRankings() {
    const el = document.getElementById('an-consistency'), ps = S.data.players;
    if (!el) return;
    if (!ps.length) { el.innerHTML = '<div class="empty"><div class="empty-ico">⚖️</div><p class="empty-txt">No players yet.</p></div>'; return; }
    const rows = ps
      .map((p) => {
        const cs = calcConsistency(p.id, 'singles'), cd = calcConsistency(p.id, 'doubles');
        const scores = [cs.score, cd.score].filter((v) => v !== null);
        const avg = scores.length ? scores.reduce((s, v) => s + v, 0) / scores.length : -1;
        return { p, cs, cd, avg };
      })
      .sort((a, b) => b.avg - a.avg);
    let html = `<div class="card"><div class="card-title">⚖️ Consistency Rankings</div><p style="font-size:.76rem;color:var(--txt2);margin-bottom:12px">Low ELO-swing variance = steady; high variance = boom/bust. Needs 4+ matches per format.</p><div class="tbl-wrap"><table><thead><tr><th>#</th><th>Player</th><th>Singles</th><th>Doubles</th></tr></thead><tbody>`;
    rows.forEach((r, i) => {
      const rc = i === 0 && r.avg >= 0 ? 'r1' : i === 1 && r.avg >= 0 ? 'r2' : i === 2 && r.avg >= 0 ? 'r3' : '';
      html += `<tr><td class="rank-c ${rc}">${i + 1}</td><td style="font-weight:700">${nameLink(r.p.id, r.p.name)}</td><td>${consCell(r.cs)}</td><td>${consCell(r.cd)}</td></tr>`;
    });
    html += '</tbody></table></div></div>';
    el.innerHTML = html;
  }

  function renderWeekly() {
    const today = new Date();
    const cutoff = new Date(today); cutoff.setDate(cutoff.getDate() - 7);
    const cutStr = cutoff.toISOString().slice(0, 10);
    const cm = confirmedMatches();
    let recent = cm.filter((m) => m.date >= cutStr);
    let label = 'This week (last 7 days)';
    if (!recent.length) {
      const dates = [...cm.map((m) => m.date)].sort();
      if (!dates.length) { document.getElementById('awardGrid').innerHTML = '<p style="color:var(--text-3);grid-column:1/-1">No matches recorded yet.</p>'; return; }
      const lastDate = new Date(dates[dates.length - 1]);
      const wkStart = new Date(lastDate); wkStart.setDate(wkStart.getDate() - 6);
      const wkStr = wkStart.toISOString().slice(0, 10);
      recent = cm.filter((m) => m.date >= wkStr && m.date <= dates[dates.length - 1]);
      label = `Best week ever (${wkStr} to ${dates[dates.length - 1]})`;
    }
    document.getElementById('awardWeekNote').textContent = label;
    const ps = S.data.players;
    const gains = {}, matchCount = {}, sweeps = {}, upsets = {};
    for (const pid of ps.map((p) => p.id)) { gains[pid] = 0; matchCount[pid] = 0; sweeps[pid] = 0; upsets[pid] = []; }
    const sc = SC();
    for (const m of recent) {
      const wT = m.winner === 'a' ? m.team_a : m.team_b, lT = m.winner === 'a' ? m.team_b : m.team_a;
      for (const [pid, ch] of Object.entries(m.elo_changes || {})) { gains[pid] = (gains[pid] || 0) + ch; matchCount[pid] = (matchCount[pid] || 0) + 1; }
      const isSweep = (m.format === 'bo3' && ((m.score_a === 2 && m.score_b === 0) || (m.score_a === 0 && m.score_b === 2))) || (m.format === 'bo5' && ((m.score_a === 3 && m.score_b === 0) || (m.score_a === 0 && m.score_b === 3)));
      if (isSweep) for (const pid of wT) sweeps[pid] = (sweeps[pid] || 0) + 1;
      const wAvg = wT.reduce((s, id) => s + (sc.eS[id] || 1000), 0) / wT.length;
      const lAvg = lT.reduce((s, id) => s + (sc.eS[id] || 1000), 0) / lT.length;
      const gap = Math.round(lAvg - wAvg);
      if (gap > 0) for (const pid of wT) upsets[pid].push({ gap, date: m.date });
    }
    const maxGainP = ps.filter((p) => gains[p.id] > 0).sort((a, b) => gains[b.id] - gains[a.id])[0];
    const workhorse = ps.filter((p) => matchCount[p.id] > 0).sort((a, b) => matchCount[b.id] - matchCount[a.id])[0];
    const dominator = ps.filter((p) => sweeps[p.id] > 0).sort((a, b) => sweeps[b.id] - sweeps[a.id])[0];
    const giantKiller = ps.filter((p) => upsets[p.id]?.length).sort((a, b) => Math.max(...(upsets[b.id] || []).map((u) => u.gap)) - Math.max(...(upsets[a.id] || []).map((u) => u.gap)))[0];
    const teamGains = {};
    for (const m of recent.filter((r) => r.type === 'doubles')) {
      const wT = m.winner === 'a' ? m.team_a : m.team_b;
      const key = [...wT].sort().join(':');
      teamGains[key] = teamGains[key] || { key, pids: wT, gain: 0 };
      teamGains[key].gain += Object.values(m.elo_changes || {}).filter((v) => v > 0).reduce((s, v) => s + v, 0) / wT.length;
    }
    const bestTeam = Object.values(teamGains).sort((a, b) => b.gain - a.gain)[0];
    const clutchWinner = recent.filter((m) => m.format === 'bo3' && ((m.score_a === 2 && m.score_b === 1) || (m.score_a === 1 && m.score_b === 2)));
    const clutchPid = clutchWinner.length ? (clutchWinner[0].winner === 'a' ? clutchWinner[0].team_a[0] : clutchWinner[0].team_b[0]) : null;
    const aw = (ico, cat, player, val, sub) =>
      player ? `<div class="award-card"><div class="award-ico">${ico}</div><div class="award-cat">${cat}</div><div class="award-name">${esc(player)}</div><div class="award-val">${val}</div><div class="award-sub">${sub}</div></div>` : `<div class="award-card"><div class="award-ico">${ico}</div><div class="award-cat">${cat}</div><div class="award-none">No winner this period</div></div>`;

    document.getElementById('awardGrid').innerHTML = [
      aw('🏆', 'Player of the Week', maxGainP?.name, `+${gains[maxGainP?.id] || 0} ELO`, 'Most ELO gained'),
      aw('💪', 'Workhorse', workhorse?.name, `${matchCount[workhorse?.id] || 0} matches`, 'Most matches played'),
      aw('🐶', 'Giant Killer', giantKiller?.name, giantKiller ? `+${Math.max(...(upsets[giantKiller.id] || []).map((u) => u.gap))} ELO gap` : '—', 'Biggest upset win'),
      aw('⚡', 'Dominator', dominator?.name, `${sweeps[dominator?.id] || 0} sweeps`, 'Most match sweeps'),
      aw('📈', 'Most Improved', maxGainP?.name, `+${gains[maxGainP?.id] || 0}`, 'Biggest positive ELO delta'),
      aw('🤝', 'Team of the Week', bestTeam ? bestTeam.pids.map((id) => getP(id)?.name || '?').join(' & ') : '', bestTeam ? `+${bestTeam.gain.toFixed(0)} avg ELO` : '—', 'Best doubles partnership'),
      aw('🎯', 'Clutch Performer', clutchPid ? getP(clutchPid)?.name : '', 'Most close wins', 'Won tight deciders'),
    ].join('');
  }

  function renderGraveyard() {
    const sc = SC(), ps = S.data.players, wrap = document.getElementById('graveyardWrap');
    if (!ps.length) { wrap.innerHTML = '<div class="empty"><div class="empty-ico">☠️</div><p class="empty-txt">No players to haunt yet.</p></div>'; return; }
    const gc = (ico, lbl, player, val, sub) => `<div class="gc"><div class="gc-ico">${ico}</div><div class="gc-lbl">${lbl}</div><div class="gc-name">${esc(player || '—')}</div><div class="gc-val">${val}</div><div class="gc-sub">${sub}</div></div>`;
    const bf = ps.map((p) => ({ p, fall: Math.max((sc.pkS[p.id]?.elo || 1000) - getPElo(p, 'singles'), (sc.pkD[p.id]?.elo || 1000) - getPElo(p, 'doubles')) })).sort((a, b) => b.fall - a.fall)[0];
    const wm = ps.map((p) => { let worst = { val: 0, mo: null }; for (const [mo, v] of Object.entries(sc.monthG[p.id] || {})) { if (v < 0 && -v > worst.val) worst = { val: -v, mo }; } return { p, worst }; }).sort((a, b) => b.worst.val - a.worst.val)[0];
    const ms = ps.map((p) => ({ p, n: sc.swptN[p.id] || 0 })).sort((a, b) => b.n - a.n)[0];
    const ls = ps.map((p) => ({ p, len: sc.maxLStr[p.id]?.len || 0 })).sort((a, b) => b.len - a.len)[0];
    const bl = ps.map((p) => ({ p, v: sc.mLs[p.id]?.val || 0, d: sc.mLs[p.id]?.date })).sort((a, b) => b.v - a.v)[0];
    const under = ps.map((p) => ({ p, below: Math.max(0, 1000 - getPElo(p, 'singles'), 1000 - getPElo(p, 'doubles')) })).sort((a, b) => b.below - a.below)[0];
    wrap.innerHTML = `<div class="grave-page"><div class="grave-hdr">☠️ Records of Infamy <span style="font-size:.75rem;font-weight:500;opacity:.6">— presented with affection</span></div><div class="grave-grid">
      ${gc('📉', 'Biggest Fall from Peak', bf?.p.name, bf?.fall > 0 ? `-${bf.fall} ELO` : '—', bf?.fall > 0 ? `Peak was ${Math.max(sc.pkS[bf.p.id]?.elo || 1000, sc.pkD[bf.p.id]?.elo || 1000)}` : 'Holding strong')}
      ${gc('💸', 'Worst Month Ever', wm?.worst.val > 0 ? wm.p.name : '—', wm?.worst.val > 0 ? `-${wm.worst.val} ELO` : '—', wm?.worst.mo || '')}
      ${gc('😵', 'Most Times Swept', ms?.n > 0 ? ms.p.name : '—', ms?.n > 0 ? `${ms.n}×` : '—', 'Lost 0-2 or 0-3')}
      ${gc('💀', 'Longest Losing Streak', ls?.len > 0 ? ls.p.name : '—', ls?.len > 0 ? `${ls.len} losses` : '—', 'In singles')}
      ${gc('⚡', 'Biggest Single-Match Loss', bl?.v > 0 ? bl.p.name : '—', bl?.v > 0 ? `-${bl.v} ELO` : '—', bl?.d || '')}
      ${gc('🌊', 'Most ELO Below 1000', under?.below > 0 ? under.p.name : 'Everyone is fine!', under?.below > 0 ? `-${under.below}` : '🎉', under?.below > 0 ? 'Currently underwater' : '')}
    </div></div>`;
  }

  function computeFormatStats(pid) {
    const stats = { single: { w: 0, l: 0 }, bo3: { w: 0, l: 0 }, bo5: { w: 0, l: 0 } };
    let clutchW = 0, clutchL = 0;
    for (const m of confirmedMatches()) {
      if (![...m.team_a, ...m.team_b].includes(pid)) continue;
      const onA = m.team_a.includes(pid);
      const won = (onA && m.winner === 'a') || (!onA && m.winner === 'b');
      if (stats[m.format]) stats[m.format][won ? 'w' : 'l']++;
      const maxG = m.format === 'bo5' ? 5 : m.format === 'bo3' ? 3 : 1;
      const totalSets = (m.games || []).length || (m.score_a + m.score_b);
      if (maxG > 1 && totalSets === maxG) { if (won) clutchW++; else clutchL++; }
    }
    return { stats, clutchW, clutchL };
  }

  function fmtCell(rec) {
    const tot = rec.w + rec.l;
    if (!tot) return '<span style="color:var(--text-3)">—</span>';
    const wr = Math.round((rec.w / tot) * 100);
    const cls = wr >= 60 ? 'wr-hi' : wr >= 40 ? 'wr-md' : 'wr-lo';
    return `<span class="w-c">${rec.w}</span>–<span class="l-c">${rec.l}</span> <span class="${cls}" style="font-size:.72rem">(${wr}%)</span>`;
  }

  function renderFormatBreakdown() {
    const el = document.getElementById('an-formats'), ps = S.data.players;
    if (!ps.length) { el.innerHTML = '<div class="empty"><div class="empty-ico">🎮</div><p class="empty-txt">No players yet.</p></div>'; return; }
    let html = `<div class="card"><div class="card-title">🎮 Performance by Format &amp; Clutch Factor</div><p style="font-size:.78rem;color:var(--text-2);margin-bottom:14px"><strong>Clutch</strong> = matches that went the full distance (a deciding final game in BO3/BO5) — shows who performs best under maximum pressure.</p><div class="tbl-wrap"><table><thead><tr><th>Player</th><th>Single Game</th><th>Best of 3</th><th>Best of 5</th><th>Clutch (deciders)</th></tr></thead><tbody>`;
    const rows = ps.map((p) => ({ p, f: computeFormatStats(p.id) })).sort((a, b) => {
      const ta = a.f.clutchW + a.f.clutchL, tb = b.f.clutchW + b.f.clutchL;
      return (tb ? b.f.clutchW / tb : -1) - (ta ? a.f.clutchW / ta : -1);
    });
    for (const { p, f } of rows) {
      const clutchTot = f.clutchW + f.clutchL;
      const clutchDisp = clutchTot ? fmtCell({ w: f.clutchW, l: f.clutchL }) : '<span style="color:var(--text-3)">No deciders yet</span>';
      html += `<tr><td style="font-weight:700">${nameLink(p.id, p.name)}</td><td>${fmtCell(f.stats.single)}</td><td>${fmtCell(f.stats.bo3)}</td><td>${fmtCell(f.stats.bo5)}</td><td>${clutchDisp}</td></tr>`;
    }
    html += '</tbody></table></div></div>';
    el.innerHTML = html;
  }

  /* ═══════════════════════════════════════
     PROFILE PAGE
  ═══════════════════════════════════════ */
  function nameLink(pid, name) { return `<span class="pname-link" onclick="event.stopPropagation();window._openProfile('${pid}')">${esc(name || '?')}</span>`; }
  window._openProfile = function (pid) {
    if (!getP(pid)) return;
    const cur = document.querySelector('.pg.on')?.id;
    if (cur && cur !== 'pg-profile') S.profileReturn = cur.replace('pg-', '');
    S.profilePid = pid;
    switchPage('profile');
  };

  function getRank(pid, type) {
    const sorted = [...S.data.players].sort((a, b) => getPElo(b, type) - getPElo(a, type));
    return { rank: sorted.findIndex((p) => p.id === pid) + 1, total: sorted.length };
  }

  function computeHeatmapCols(pid, weeks = 26) {
    const days = {};
    for (const m of confirmedMatches()) {
      if (![...m.team_a, ...m.team_b].includes(pid)) continue;
      const onA = m.team_a.includes(pid);
      const won = (onA && m.winner === 'a') || (!onA && m.winner === 'b');
      if (!days[m.date]) days[m.date] = { w: 0, l: 0 };
      if (won) days[m.date].w++; else days[m.date].l++;
    }
    const today = new Date();
    const lastSat = new Date(today); lastSat.setDate(today.getDate() + (6 - today.getDay()));
    const firstSun = new Date(lastSat); firstSun.setDate(lastSat.getDate() - (weeks * 7 - 1));
    const cols = [];
    for (let w = 0; w < weeks; w++) {
      const col = [];
      for (let d = 0; d < 7; d++) {
        const dt = new Date(firstSun); dt.setDate(firstSun.getDate() + w * 7 + d);
        const key = dt.toISOString().slice(0, 10);
        const rec = days[key]; const future = dt > today;
        let cls = 'hm-empty';
        if (!future && rec) { if (rec.w > 0 && rec.l === 0) cls = 'hm-win'; else if (rec.l > 0 && rec.w === 0) cls = 'hm-loss'; else cls = 'hm-mix'; }
        col.push({ date: key, cls, future, rec, month: dt.getMonth() });
      }
      cols.push(col);
    }
    return cols;
  }

  function renderHeatmap(pid) {
    const cols = computeHeatmapCols(pid, 26);
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let lastMonth = -1, lblRow = '<div class="hm-grid" style="margin-bottom:2px">', grid = '<div class="hm-grid">';
    for (const col of cols) {
      const m = col[0].month; let lbl = '';
      if (m !== lastMonth) { lbl = MONTHS[m]; lastMonth = m; }
      lblRow += `<div class="hm-month-lbl" style="width:11px;overflow:visible;white-space:nowrap">${lbl}</div>`;
      grid += '<div class="hm-col">';
      for (const cell of col) {
        const title = cell.future ? '' : `${cell.date}${cell.rec ? ` — ${cell.rec.w}W ${cell.rec.l}L` : ' — no matches'}`;
        grid += `<div class="hm-cell ${cell.future ? 'hm-empty' : cell.cls}" title="${title}" style="${cell.future ? 'opacity:.25' : ''}"></div>`;
      }
      grid += '</div>';
    }
    lblRow += '</div>'; grid += '</div>';
    return `<div class="hm-wrap">${lblRow}${grid}<div class="hm-legend"><div class="hm-leg-item"><div class="hm-leg-sq hm-win"></div>Win day</div><div class="hm-leg-item"><div class="hm-leg-sq hm-loss"></div>Loss day</div><div class="hm-leg-item"><div class="hm-leg-sq hm-mix"></div>Mixed</div><div class="hm-leg-item"><div class="hm-leg-sq hm-empty"></div>No matches</div></div></div>`;
  }

  function computeAchievements(pid, sc) {
    const p = getP(pid); if (!p) return [];
    const stats = getPlayerStats(p);
    const doubles = ELO.getTypeStats(p, 'doubles', S.activeSport);
    const cons = calcConsistency(pid);
    return [
      { ico: '🎯', name: 'First Blood', desc: 'Win your first match', unlocked: stats.wins > 0 },
      { ico: '💀', name: '7-0 Specialist', desc: 'Win a game 7-0', unlocked: (sc.nilW[pid] || 0) > 0 },
      { ico: '🔥', name: 'On Fire', desc: '3+ win streak', unlocked: (sc.lsS[pid]?.len || 0) >= 3 || (sc.lsD[pid]?.len || 0) >= 3 },
      { ico: '🏆', name: 'Century Club', desc: 'Reach 1100+ ELO', unlocked: Math.max(sc.pkS[pid]?.elo || 1000, sc.pkD[pid]?.elo || 1000) >= 1100 },
      { ico: '🐶', name: 'Giant Killer', desc: 'Win with ELO gap ≥100', unlocked: (sc.upS[pid]?.gap || 0) >= 100 || (sc.upD[pid]?.gap || 0) >= 100 },
      { ico: '⚡', name: 'Sweep Master', desc: 'Win a BO3/BO5 sweep', unlocked: (sc.bo3W[pid] || 0) + (sc.bo5W[pid] || 0) > 0 },
      { ico: '🎾', name: 'Doubles Debut', desc: 'Play a doubles match', unlocked: doubles.played > 0 },
      { ico: '👑', name: 'Crowned', desc: 'Reach #1 ranking', unlocked: sc.thS.some((r) => r.pid === pid) || sc.thD.some((r) => r.pid === pid) },
      { ico: '🏅', name: 'Champion', desc: 'Win a tournament', unlocked: (p.tournament_wins || 0) > 0 },
      { ico: '📅', name: 'Veteran', desc: 'Play 20+ matches', unlocked: stats.matches_played >= 20 },
      { ico: '🎯', name: 'Sharpshooter', desc: 'Consistency 80+', unlocked: (cons.score || 0) >= 80 },
      { ico: '💪', name: 'Marathon', desc: 'Play a Best-of-5', unlocked: confirmedMatches().some((m) => m.format === 'bo5' && [...m.team_a, ...m.team_b].includes(pid)) },
    ];
  }

  function renderAchievements(pid, sc) {
    return `<div class="ach-grid">${computeAchievements(pid, sc).map((a) => `<div class="ach-badge ${a.unlocked ? 'unlocked' : 'locked'}" title="${esc(a.desc)}"><div class="ach-ico">${a.ico}</div><div class="ach-name">${esc(a.name)}</div></div>`).join('')}</div>`;
  }

  function renderProfileH2H(pid) {
    const recs = {};
    for (const m of confirmedMatches()) {
      const onA = m.team_a.includes(pid), onB = m.team_b.includes(pid);
      if (!onA && !onB) continue;
      const oppTeam = onA ? m.team_b : m.team_a;
      const won = (onA && m.winner === 'a') || (onB && m.winner === 'b');
      for (const opp of oppTeam) {
        if (!recs[opp]) recs[opp] = { s: { w: 0, l: 0 }, d: { w: 0, l: 0 } };
        const bucket = m.type === 'singles' ? recs[opp].s : recs[opp].d;
        if (won) bucket.w++; else bucket.l++;
      }
    }
    const opps = Object.keys(recs).map((oid) => ({ oid, p: getP(oid), ...recs[oid] })).filter((x) => x.p);
    if (!opps.length) return '<p style="color:var(--text-3);font-size:.82rem">No head-to-head matches recorded yet.</p>';
    opps.sort((a, b) => b.s.w + b.s.l + b.d.w + b.d.l - (a.s.w + a.s.l + a.d.w + a.d.l));
    let html = '<div class="tbl-wrap"><table><thead><tr><th>Opponent</th><th>Singles W–L</th><th>Doubles W–L</th><th>Overall</th></tr></thead><tbody>';
    for (const o of opps) {
      const totW = o.s.w + o.d.w, totL = o.s.l + o.d.l;
      html += `<tr><td style="font-weight:700">${nameLink(o.oid, o.p.name)}</td><td>${o.s.w + o.s.l > 0 ? `<span class="w-c">${o.s.w}</span> – <span class="l-c">${o.s.l}</span>` : '—'}</td><td>${o.d.w + o.d.l > 0 ? `<span class="w-c">${o.d.w}</span> – <span class="l-c">${o.d.l}</span>` : '—'}</td><td><span class="${totW >= totL ? 'w-c' : 'l-c'}">${totW} – ${totL}</span></td></tr>`;
    }
    html += '</tbody></table></div>';
    return html;
  }

  function renderProfileRecent(pid) {
    const ms = confirmedMatches().filter((m) => [...m.team_a, ...m.team_b].includes(pid)).slice(-15).reverse();
    if (!ms.length) return '<p style="color:var(--text-3);font-size:.82rem">No matches played yet.</p>';
    let html = '<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Opponent(s)</th><th>Result</th><th>ELO Δ</th></tr></thead><tbody>';
    for (const m of ms) {
      const onA = m.team_a.includes(pid);
      const oppTeam = onA ? m.team_b : m.team_a;
      const won = (onA && m.winner === 'a') || (!onA && m.winner === 'b');
      const ch = m.elo_changes?.[pid] || 0;
      const opps = oppTeam.map((id) => nameLink(id, getP(id)?.name || '?')).join(' & ');
      const tB = m.type === 'doubles' ? '<span class="badge b-dbl">D</span>' : '<span class="badge b-sgl">S</span>';
      html += `<tr><td style="font-size:.8rem;white-space:nowrap">${m.date}</td><td>${tB}</td><td>${opps}</td><td>${won ? '<span class="badge b-bo3">🏆 Win</span>' : '<span class="badge b-s1">Loss</span>'}</td><td class="${ch > 0 ? 'elo-pos' : 'elo-neg'}" onclick="window._showEloBreakdown('${m.id}','${pid}')">${ch > 0 ? '+' : ''}${ch}</td></tr>`;
    }
    html += '</tbody></table></div>';
    return html;
  }

  function getGoalProgress(player, goal) {
    const sportId = goal.sport_id || S.activeSport;
    if (goal.metric === 'rating') {
      const type = goal.category === 'doubles' ? 'doubles' : 'singles';
      return ELO.getPElo(player, type, sportId);
    }
    return S.data.matches.filter((match) =>
      (match.status || 'confirmed') === 'confirmed' &&
      (match.sport_id || 'squash') === sportId &&
      (goal.category === 'all' || match.type === goal.category) &&
      [...match.team_a, ...match.team_b].includes(player.id)
    ).length;
  }

  function renderPlayerGoals(pid) {
    const player = getP(pid);
    if (!player) return '';
    const goals = Array.isArray(player.goals) ? player.goals : [];
    if (!goals.length) {
      return `<p style="font-size:.76rem;color:var(--txt3)">${S.viewMode ? 'No goals set.' : 'Set a few targets to keep progress focused.'}</p>`;
    }
    const today = new Date().toISOString().slice(0, 10);
    return `<div class="goal-list">${goals.map((goal) => {
      const current = getGoalProgress(player, goal);
      const complete = current >= goal.target;
      const progress = Math.min(100, Math.round((current / goal.target) * 100));
      const sportName = SquashSports.getProfile(S.data.settings, goal.sport_id || S.activeSport).name;
      const metricLabel = goal.metric === 'rating'
        ? `${goal.category === 'doubles' ? 'Doubles' : 'Singles'} ELO`
        : `${goal.category === 'all' ? 'all' : goal.category} matches`;
      const due = goal.due_date
        ? `<span class="${!complete && goal.due_date < today ? 'elo-neg' : ''}">${!complete && goal.due_date < today ? 'Overdue · ' : 'Due · '}${esc(goal.due_date)}</span>`
        : '<span>No deadline</span>';
      return `<div class="goal-item">
        <div class="goal-head"><span class="${complete ? 'goal-done' : ''}">${complete ? '✓ ' : ''}${esc(metricLabel)}: ${goal.target} · ${esc(sportName)}</span>${S.viewMode ? '' : `<button type="button" class="btn btn-ghost btn-xs" data-delete-goal="${esc(goal.id)}" aria-label="Remove goal">Remove</button>`}</div>
        <div class="goal-track"><div class="goal-fill" style="width:${progress}%"></div></div>
        <div class="goal-meta"><span>${current} / ${goal.target} · ${progress}%</span>${due}</div>
      </div>`;
    }).join('')}</div>`;
  }

  function openPlayerGoalEditor(pid) {
    if (S.viewMode) return;
    const normalized = DB.normalizeSettings(S.data.settings);
    const profiles = normalized.sport_profiles;
    const sports = Object.values(profiles).filter((profile) =>
      normalized.enabled_sports.includes(profile.id)
    );
    const sportOptions = sports.map((sport) =>
      `<option value="${esc(sport.id)}" ${sport.id === S.activeSport ? 'selected' : ''}>${esc(sport.name)}</option>`
    ).join('');
    openModal('Add player goal', `<div class="col" style="gap:10px;">
      <label>Goal type<select id="goalMetric"><option value="rating">Reach an ELO rating</option><option value="matches">Play a number of matches</option></select></label>
      <label>Rating / match category<select id="goalCategory"><option value="singles">Singles</option><option value="doubles">Doubles</option><option value="all">All match types</option></select></label>
      <label>Sport<select id="goalSport">${sportOptions}</select></label>
      <label>Target<input id="goalTarget" type="number" min="1" max="3000" step="1" placeholder="e.g. 1200"></label>
      <label>Optional deadline<input id="goalDueDate" type="date"></label>
      <p id="goalError" class="edit-error" role="alert"></p>
      <div class="row"><button class="btn btn-p" id="btnSavePlayerGoal">Save goal</button><button class="btn btn-ghost" id="btnCancelPlayerGoal">Cancel</button></div>
    </div>`);
    const metric = document.getElementById('goalMetric');
    const category = document.getElementById('goalCategory');
    const target = document.getElementById('goalTarget');
    metric.addEventListener('change', () => {
      category.querySelector('[value="all"]').disabled = metric.value === 'rating';
      if (metric.value === 'rating' && category.value === 'all') category.value = 'singles';
      target.max = metric.value === 'rating' ? '3000' : '10000';
      target.placeholder = metric.value === 'rating' ? 'e.g. 1200' : 'e.g. 20';
    });
    metric.dispatchEvent(new Event('change'));
    document.getElementById('btnCancelPlayerGoal').addEventListener('click', closeModal);
    document.getElementById('btnSavePlayerGoal').addEventListener('click', async () => {
      const metricValue = metric.value;
      const categoryValue = category.value;
      const targetValue = Number(target.value);
      const errorEl = document.getElementById('goalError');
      if (!Number.isInteger(targetValue) || targetValue < 1 ||
          (metricValue === 'rating' && targetValue > 3000) ||
          (metricValue === 'matches' && targetValue > 10000)) {
        errorEl.textContent = 'Enter a positive whole-number target.';
        return;
      }
      if (metricValue === 'rating' && categoryValue === 'all') {
        errorEl.textContent = 'Choose Singles or Doubles for an ELO goal.';
        return;
      }
      const player = getP(pid);
      if (!player) return;
      const goal = {
        id: genId(),
        metric: metricValue,
        category: categoryValue,
        sport_id: document.getElementById('goalSport').value,
        target: targetValue,
        due_date: document.getElementById('goalDueDate').value || null,
        created_at: new Date().toISOString().slice(0, 10),
      };
      player.goals = Array.isArray(player.goals) ? player.goals : [];
      player.goals.push(goal);
      persistLocal();
      closeModal();
      refreshAll();
      try {
        if (!S.viewMode) await DB.syncRecalculatedState(S.slug, S.name, S.data);
      } catch (error) {
        console.error('Player goal cloud sync failed:', error);
        toast('⚠️ Goal saved on this device; cloud sync failed: ' + error.message);
      }
    });
  }

  async function deletePlayerGoal(pid, goalId) {
    if (S.viewMode || !confirm('Remove this goal?')) return;
    const player = getP(pid);
    if (!player) return;
    player.goals = (Array.isArray(player.goals) ? player.goals : []).filter((goal) => goal.id !== goalId);
    persistLocal();
    refreshAll();
    try {
      await DB.syncRecalculatedState(S.slug, S.name, S.data);
    } catch (error) {
      console.error('Player goal cloud sync failed:', error);
      toast('⚠️ Goal removed on this device; cloud sync failed: ' + error.message);
    }
  }

  let profileChartType = 'singles';
  function renderProfile(pid) {
    const wrap = document.getElementById('profileWrap');
    const p = getP(pid);
    if (!p) { wrap.innerHTML = '<div class="empty"><div class="empty-ico">👤</div><p class="empty-txt">Player not found.</p></div>'; return; }
    const sc = SC();
    const rS = getRank(pid, 'singles'), rD = getRank(pid, 'doubles');
    const eloS = getPElo(p, 'singles'), eloD = getPElo(p, 'doubles');
    const playerStats = getPlayerStats(p);
    const peak = Math.max(sc.pkS[pid]?.elo || 1000, sc.pkD[pid]?.elo || 1000);
    const wr = playerStats.matches_played > 0 ? Math.round((playerStats.wins / playerStats.matches_played) * 100) : 0;
    const initial = (p.name || '?').trim().charAt(0).toUpperCase();
    const pill = (lbl, val, col) => `<div class="profile-pill"><div class="profile-pill-v" style="${col ? `color:${col}` : ''}">${val}</div><div class="profile-pill-l">${lbl}</div></div>`;

    wrap.innerHTML = `
      <div class="profile-hero">
        <div class="profile-avatar">${esc(initial)}</div>
        <div style="flex:1;min-width:200px">
          <div class="profile-name">${esc(p.name)}</div>
          <div class="profile-rank">${esc(SquashSports.getProfile(S.data.settings, S.activeSport).name)} — Singles #${rS.rank}/${rS.total} &nbsp;·&nbsp; Doubles #${rD.rank}/${rD.total}</div>
          <div class="profile-pills">
            ${pill('Singles ELO', eloS, 'var(--court-mid)')}
            ${pill('Doubles ELO', eloD, 'var(--blue)')}
            ${pill('Peak ELO', peak, 'var(--gold)')}
            ${pill('Matches', playerStats.matches_played)}
            ${pill('Win Rate', wr + '%', wr >= 60 ? '#16a34a' : wr >= 40 ? 'var(--warn)' : 'var(--danger)')}
            ${pill('Titles', p.tournament_wins || 0, 'var(--gold)')}
          </div>
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">${confidenceBadge(p, 'singles')} ${confidenceBadge(p, 'doubles')}</div>
          <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap">${consBadge(pid, 'singles', 'Singles Consistency')}${consBadge(pid, 'doubles', 'Doubles Consistency')}</div>
        </div>
      </div>
      <div class="card"><div class="card-title">📅 Activity Heatmap <span style="font-weight:400;font-size:.74rem;color:var(--text-3)">— last 6 months</span></div>${renderHeatmap(pid)}</div>
      <div class="card"><div class="card-title">📈 ELO History</div><div class="tgl" id="profChartToggle" style="margin-bottom:10px"><button class="tgl-btn ${profileChartType === 'singles' ? 'on' : ''}" data-pct="singles">Singles</button><button class="tgl-btn ${profileChartType === 'doubles' ? 'on' : ''}" data-pct="doubles">Doubles</button></div><div class="chart-svg-wrap"><svg id="profChartSvg" viewBox="0 0 780 240" style="width:100%;min-width:320px;display:block"></svg></div></div>
      <div class="card"><div class="card-title">🎯 Player Goals ${S.viewMode ? '' : `<button class="btn btn-p btn-xs" id="btnAddPlayerGoal">+ Add goal</button>`}</div><p style="font-size:.68rem;color:var(--txt3);margin-bottom:10px">Rating confidence: under 5 matches is Provisional, 5–19 is Building, and 20+ is Established. Confidence is shown separately for each sport and match type.</p>${renderPlayerGoals(pid)}</div>
      <div class="card"><div class="card-title">🏅 Achievements</div>${renderAchievements(pid, sc)}</div>
      <div class="card"><div class="card-title">⚔ Head-to-Head Records</div>${renderProfileH2H(pid)}</div>
      <div class="card"><div class="card-title">🕐 Recent Matches</div>${renderProfileRecent(pid)}</div>`;

    document.getElementById('profChartToggle').addEventListener('click', (e) => {
      if (!e.target.classList.contains('tgl-btn')) return;
      document.querySelectorAll('#profChartToggle .tgl-btn').forEach((b) => b.classList.remove('on'));
      e.target.classList.add('on');
      profileChartType = e.target.dataset.pct;
      drawEloChart('profChartSvg', [pid], profileChartType);
    });
    document.getElementById('btnAddPlayerGoal')?.addEventListener('click', () => openPlayerGoalEditor(pid));
    wrap.querySelectorAll('[data-delete-goal]').forEach((button) => {
      button.addEventListener('click', () => deletePlayerGoal(pid, button.dataset.deleteGoal));
    });
    drawEloChart('profChartSvg', [pid], profileChartType);
  }

  /* ═══════════════════════════════════════
     SESSIONS
  ═══════════════════════════════════════ */
  function computeSessions() {
    const byDate = {};
    for (const m of confirmedMatches()) { (byDate[m.date] = byDate[m.date] || []).push(m); }
    return Object.keys(byDate).sort().reverse().map((date) => {
      const matches = byDate[date];
      const gains = {}; const participants = new Set(); let sevenNils = 0, sweeps = 0;
      for (const m of matches) {
        for (const pid of [...m.team_a, ...m.team_b]) participants.add(pid);
        for (const [pid, ch] of Object.entries(m.elo_changes || {})) gains[pid] = (gains[pid] || 0) + ch;
        sevenNils += m.seven_nil_count || 0;
        if ((m.format === 'bo3' && (m.score_a === 0 || m.score_b === 0)) || (m.format === 'bo5' && (m.score_a === 0 || m.score_b === 0))) sweeps++;
      }
      const sortedG = Object.entries(gains).sort((a, b) => b[1] - a[1]);
      const mvp = sortedG[0] ? { pid: sortedG[0][0], gain: sortedG[0][1] } : null;
      const worstEntry = sortedG[sortedG.length - 1];
      const worst = worstEntry && worstEntry[1] < 0 ? { pid: worstEntry[0], gain: worstEntry[1] } : null;
      return { date, matches, participants: [...participants], mvp, worst, sevenNils, sweeps, gains };
    });
  }

  function renderSessions() {
    const wrap = document.getElementById('sessionsWrap');
    const sessions = computeSessions();
    if (!sessions.length) { wrap.innerHTML = '<div class="empty"><div class="empty-ico">🗓</div><p class="empty-txt">No matches recorded yet — sessions appear once you log matches.</p></div>'; return; }
    if (!S.openSessions) S.openSessions = new Set([sessions[0].date]);
    wrap.innerHTML = sessions
      .map((s) => {
        const open = S.openSessions.has(s.date);
        const d = new Date(s.date + 'T00:00:00');
        const dayName = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
        let body = '';
        if (open) {
          const mvp = s.mvp ? `<span class="session-mvp">🏆 ${nameLink(s.mvp.pid, getP(s.mvp.pid)?.name)} +${s.mvp.gain} ELO</span>` : '';
          const worst = s.worst ? `<span class="session-mvp" style="background:var(--danger-bg);border-color:#fca5a5;color:var(--danger)">📉 ${nameLink(s.worst.pid, getP(s.worst.pid)?.name)} ${s.worst.gain} ELO</span>` : '';
          const extras = [];
          if (s.sevenNils > 0) extras.push(`<span class="badge b-nil">💀 ${s.sevenNils} × 7-Nil</span>`);
          if (s.sweeps > 0) extras.push(`<span class="badge b-bo3">⚡ ${s.sweeps} sweep${s.sweeps !== 1 ? 's' : ''}</span>`);
          const rows = s.matches
            .map((m) => {
              const tA = m.team_a.map((id) => getP(id)?.name || '?').join(' & '), tB = m.team_b.map((id) => getP(id)?.name || '?').join(' & ');
              const winner = m.winner === 'a' ? tA : tB;
              const tBadge = m.type === 'doubles' ? '<span class="badge b-dbl">D</span>' : '<span class="badge b-sgl">S</span>';
              const gS = (m.games || []).length
                ? m.games.map((g) => `${g.a}-${g.b}${Number.isInteger(g.tiebreak_a) ? ` (${g.tiebreak_a}-${g.tiebreak_b} TB)` : ''}`).join(', ')
                : `${m.score_a}-${m.score_b} sets`;
              const elo = Object.entries(m.elo_changes || {}).map(([pid, ch]) => `${esc(getP(pid)?.name || '?')}: <span class="${ch > 0 ? 'elo-pos' : 'elo-neg'}">${ch > 0 ? '+' : ''}${ch}</span>`).join(' · ');
              return `<tr><td>${tBadge}</td><td><strong>🏆 ${esc(winner)}</strong><br><span style="color:var(--text-3);font-size:.7rem">${esc(tA)} vs ${esc(tB)}</span></td><td style="font-family:var(--mono);font-size:.76rem">${gS}</td><td style="font-size:.74rem">${elo}</td></tr>`;
            })
            .join('');
          body = `<div class="session-body">${mvp}${worst}${extras.join(' ')}<table class="session-mini-tbl" style="margin-top:10px"><thead><tr><th></th><th>Match</th><th>Scores</th><th>ELO Δ</th></tr></thead><tbody>${rows}</tbody></table></div>`;
        }
        return `<div class="session-card ${open ? 'open' : ''}"><div class="session-head" onclick="window._toggleSession('${s.date}')"><div><div class="session-title">${dayName}</div><div class="session-meta">${s.matches.length} match${s.matches.length !== 1 ? 'es' : ''} · ${s.participants.length} player${s.participants.length !== 1 ? 's' : ''}${s.mvp ? ` · 🏆 ${esc(getP(s.mvp.pid)?.name || '?')} led the day` : ''}</div></div><div class="session-chevron">▶</div></div>${body}</div>`;
      })
      .join('');
  }
  window._toggleSession = function (date) {
    if (!S.openSessions) S.openSessions = new Set();
    if (S.openSessions.has(date)) S.openSessions.delete(date); else S.openSessions.add(date);
    renderSessions();
  };

  /* ═══════════════════════════════════════
     TOURNAMENTS — Double Elimination
  ═══════════════════════════════════════ */
  const genTId = () => 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const genTMId = () => 'tm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);

  function tParticipantDisplay(t, pid, withLink) {
    const pt = t.participants.find((p) => p.id === pid);
    if (!pt) return '?';
    return pt.players.map((id) => (withLink ? nameLink(id, getP(id)?.name || '?') : esc(getP(id)?.name || '?'))).join(' &amp; ');
  }

  function generateNextRound(t) {
    const remaining = t.participants.filter((pt) => (t.losses[pt.id] || 0) < 2);
    if (remaining.length <= 1) { t.status = 'completed'; t.champion = remaining[0]?.id || null; return; }
    const g0 = remaining.filter((pt) => (t.losses[pt.id] || 0) === 0);
    const g1 = remaining.filter((pt) => (t.losses[pt.id] || 0) === 1);
    const rn = t.rounds.length + 1;
    if (remaining.length === 2 && g0.length === 1 && g1.length === 1) {
      t.rounds.push({ roundNum: rn, matches: [{ id: genTMId(), p1: g0[0].id, p2: g1[0].id, winner: null, loser: null, bye: false, matchRef: null, gfGame: 1, isGrandFinal: true }] });
      return;
    }
    if (remaining.length === 2 && g0.length === 0 && g1.length === 2) {
      t.rounds.push({ roundNum: rn, matches: [{ id: genTMId(), p1: g1[0].id, p2: g1[1].id, winner: null, loser: null, bye: false, matchRef: null, gfGame: 2, isGrandFinal: true }] });
      return;
    }
    const pairGroup = (group, tag) => {
      const arr = [...group], out = [];
      while (arr.length >= 2) { const a = arr.shift(), b = arr.shift(); out.push({ id: genTMId(), p1: a.id, p2: b.id, winner: null, loser: null, bye: false, matchRef: null, group: tag }); }
      if (arr.length === 1) out.push({ id: genTMId(), p1: arr[0].id, p2: null, winner: arr[0].id, loser: null, bye: true, matchRef: null, group: tag });
      return out;
    };
    t.rounds.push({ roundNum: rn, matches: [...pairGroup(g0, 'W'), ...pairGroup(g1, 'L')] });
  }

  function recalculateTournamentWins() {
    for (const player of S.data.players) player.tournament_wins = 0;
    for (const tournament of S.data.tournaments || []) {
      if (tournament.status !== 'completed' || !tournament.champion) continue;
      const champion = tournament.participants.find((participant) => participant.id === tournament.champion);
      if (champion) {
        for (const pid of champion.players) {
          const player = getP(pid);
          if (player) player.tournament_wins++;
        }
      }
    }
  }

  function rebuildTournamentLosses(tournament, throughRound) {
    tournament.losses = Object.fromEntries(tournament.participants.map((participant) => [participant.id, 0]));
    for (const round of tournament.rounds.filter((entry) => entry.roundNum <= throughRound)) {
      for (const match of round.matches) {
        if (match.loser) tournament.losses[match.loser] = (tournament.losses[match.loser] || 0) + 1;
      }
    }
    tournament.status = 'active';
    tournament.champion = null;
    tournament.runnerUp = null;
    const currentRound = tournament.rounds.find((entry) => entry.roundNum === throughRound);
    if (currentRound?.matches.length && currentRound.matches.every((match) => match.winner)) {
      generateNextRound(tournament);
    }
    if (tournament.status === 'completed' && tournament.champion) {
      const finalRound = [...tournament.rounds].reverse().find((round) => round.matches.some((match) => match.isGrandFinal && match.winner));
      tournament.runnerUp = finalRound?.matches.find((match) => match.isGrandFinal && match.winner)?.loser || null;
    }
  }

  async function correctTournamentMatch(tournament, roundNum, bracketMatch, ledgerMatch, updates) {
    const previousWinner = bracketMatch.winner;
    const ledgerIndex = S.data.matches.findIndex((match) => match.id === ledgerMatch.id);
    if (ledgerIndex < 0) throw new Error('The recorded tournament match could not be found.');
    S.data.matches[ledgerIndex] = { ...S.data.matches[ledgerIndex], ...updates };
    recalcAll();
    const corrected = S.data.matches.find((match) => match.id === ledgerMatch.id);
    const winner = corrected.winner === 'a' ? bracketMatch.p1 : bracketMatch.p2;
    bracketMatch.winner = winner;
    bracketMatch.loser = winner === bracketMatch.p1 ? bracketMatch.p2 : bracketMatch.p1;

    let removedIds = [];
    if (winner !== previousWinner) {
      const downstreamRefs = tournament.rounds
        .filter((round) => round.roundNum > roundNum)
        .flatMap((round) => round.matches.map((entry) => entry.matchRef))
        .filter(Boolean);
      removedIds = [...new Set([
        ...downstreamRefs,
        ...S.data.matches
          .filter((match) => match.tournament_id === tournament.id && Number(match.tournament_round) > roundNum)
          .map((match) => match.id),
      ])];
      const removedSet = new Set(removedIds);
      S.data.matches = S.data.matches.filter((match) => !removedSet.has(match.id));
      tournament.rounds = tournament.rounds.filter((round) => round.roundNum <= roundNum);
      rebuildTournamentLosses(tournament, roundNum);
      recalculateTournamentWins();
      recalcAll();
    }

    persistLocal();
    if (!S.viewMode) {
      if (removedIds.length) await DB.deleteMatchesByIds(S.slug, S.name, removedIds, S.data);
      await DB.syncRecalculatedState(S.slug, S.name, S.data);
      await DB.saveTournament(S.slug, S.name, tournament, S.data);
    }
    return winner !== previousWinner;
  }

  async function createTournament(name, type, format, participants) {
    const losses = {}; for (const pt of participants) losses[pt.id] = 0;
    const t = { id: genTId(), name, sport_id: S.activeSport, type, format, date_created: new Date().toISOString().slice(0, 10), status: 'active', participants, losses, rounds: [], champion: null, runnerUp: null };
    generateNextRound(t);
    S.data.tournaments.push(t);
    persistLocal();
    if (!S.viewMode) await DB.saveTournament(S.slug, S.name, t, S.data);
    return t;
  }

  async function playTournamentMatch(tid, roundNum, matchId, games, score_a, score_b) {
    const t = S.data.tournaments.find((x) => x.id === tid); if (!t) return;
    const round = t.rounds.find((r) => r.roundNum === roundNum); if (!round) return;
    const m = round.matches.find((x) => x.id === matchId); if (!m || m.winner) return;

    const team_a = t.participants.find((p) => p.id === m.p1).players;
    const team_b = t.participants.find((p) => p.id === m.p2).players;
    const date = new Date().toISOString().slice(0, 10);
    const match = await recordMatch({ date, sport_id: t.sport_id || 'squash', type: t.type, format: t.format, team_a, team_b, games, score_a, score_b, status: 'confirmed', tournament_id: t.id, tournament_round: roundNum });
    m.matchRef = match.id;

    const winA = match.winner === 'a';
    m.winner = winA ? m.p1 : m.p2;
    m.loser = winA ? m.p2 : m.p1;
    t.losses[m.loser] = (t.losses[m.loser] || 0) + 1;

    if (round.matches.every((x) => x.winner)) generateNextRound(t);

    if (t.status === 'completed' && t.champion) {
      t.runnerUp = m.loser;
      recalculateTournamentWins();
    }
    persistLocal();
    if (!S.viewMode) {
      await DB.saveTournament(S.slug, S.name, t, S.data);
      await DB.syncRecalculatedState(S.slug, S.name, S.data);
    }
  }

  function renderTournamentList() {
    const list = document.getElementById('tourList'), empty = document.getElementById('emptyTours');
    const ts = [...(S.data.tournaments || [])]
      .filter((t) => (t.sport_id || 'squash') === S.activeSport)
      .sort((a, b) => b.date_created.localeCompare(a.date_created));
    if (!ts.length) { list.innerHTML = ''; empty.style.display = 'block'; return; }
    empty.style.display = 'none';
    list.innerHTML = ts
      .map((t) => {
        const statusBadge = t.status === 'completed' ? `<span class="badge b-bo3">🏆 ${tParticipantDisplay(t, t.champion, false)}</span>` : `<span class="badge b-s1">Active — Round ${t.rounds.length}</span>`;
        const sportName = SquashSports.getProfile(S.data.settings, t.sport_id || 'squash').name;
        return `<div class="tour-list-card" onclick="window._openTournament('${t.id}')"><div><div class="tour-list-name">${esc(t.name)}</div><div class="tour-list-meta">${esc(sportName)} · ${t.type === 'doubles' ? '🎾 Doubles' : '🏸 Singles'} · ${t.format.toUpperCase()} · ${t.participants.length} ${t.type === 'doubles' ? 'teams' : 'players'} · Started ${t.date_created}</div></div>${statusBadge}</div>`;
      })
      .join('');
  }

  function renderTMatchesGroup(t, roundNum, matches) {
    if (!matches.length) return '';
    const profile = SquashSports.getProfile(S.data.settings, t.sport_id || 'squash');
    return matches
      .map((m) => {
        if (m.bye) return `<div class="tmatch"><div class="tmatch-bye">🎫 ${tParticipantDisplay(t, m.p1, false)} — bye, advances</div></div>`;
        if (m.winner) {
          const wName = tParticipantDisplay(t, m.winner, false), lName = tParticipantDisplay(t, m.loser, false);
          const md = S.data.matches.find((x) => x.id === m.matchRef);
          const scoreStr = md ? (md.games || []).map((g) => `${g.a}-${g.b}${Number.isInteger(g.tiebreak_a) ? ` (${g.tiebreak_a}-${g.tiebreak_b} TB)` : ''}`).join(', ') || `${md.score_a}–${md.score_b}` : '';
          const editButton = !S.viewMode && md
            ? `<button class="btn btn-o btn-xs" onclick="window._editTournamentMatch('${t.id}',${roundNum},'${m.id}')">Edit score</button>`
            : '';
          return `<div class="tmatch ${m.isGrandFinal ? 'tmatch-gf' : ''}"><div class="tmatch-vs"><span class="tname twinner">🏆 ${wName}</span><span style="font-family:var(--mono);font-size:.78rem;color:var(--text-3)">${scoreStr}</span></div><div class="tmatch-vs"><span class="tname tloser">${lName}</span></div>${editButton}</div>`;
        }
        const p1n = tParticipantDisplay(t, m.p1, false), p2n = tParticipantDisplay(t, m.p2, false);
        const maxG = t.format === 'bo5' ? 5 : t.format === 'bo3' ? 3 : 1;
        let inputs = '';
        for (let i = 1; i <= maxG; i++) {
          const label = profile.scoring.kind === 'sets' ? 'Set' : 'Game';
          inputs += `<div class="tgbox"><span style="font-size:.68rem;color:var(--text-3)">${label} ${i}</span><input type="number" min="0" id="tg_${m.id}_${i}_a" placeholder="A" ${profile.scoring.kind === 'sets' ? `oninput="window._tSetScore('${m.id}',${i},'${t.sport_id || 'squash'}')"` : ''}/><span style="color:var(--text-3)">–</span><input type="number" min="0" id="tg_${m.id}_${i}_b" placeholder="B" ${profile.scoring.kind === 'sets' ? `oninput="window._tSetScore('${m.id}',${i},'${t.sport_id || 'squash'}')"` : ''}/></div>`;
          if (profile.scoring.kind === 'sets') {
            inputs += `<div id="tg_${m.id}_tbWrap${i}" class="tiebreak-fields" style="display:none"><span>Tiebreak</span><input type="number" min="0" id="tg_${m.id}_tb${i}_a" placeholder="A"/><span>–</span><input type="number" min="0" id="tg_${m.id}_tb${i}_b" placeholder="B"/></div>`;
          }
        }
        return `<div class="tmatch ${m.isGrandFinal ? 'tmatch-gf' : ''}"><div class="tmatch-vs"><span class="tname">${p1n}</span><span style="color:var(--text-3);font-size:.7rem;flex:0">vs</span><span class="tname" style="text-align:right">${p2n}</span></div><div class="tmatch-score-form">${inputs}<button class="btn btn-p btn-xs" data-play-match="${m.id}" data-round="${roundNum}">Submit</button></div><div id="tmerr_${m.id}"></div></div>`;
      })
      .join('');
  }

  window._tSetScore = function (matchId, index, sportId) {
    const a = parseInt(document.getElementById(`tg_${matchId}_${index}_a`)?.value, 10);
    const b = parseInt(document.getElementById(`tg_${matchId}_${index}_b`)?.value, 10);
    const wrap = document.getElementById(`tg_${matchId}_tbWrap${index}`);
    if (!wrap) return;
    const scoring = SquashSports.getProfile(S.data.settings, sportId).scoring;
    const show = Math.max(a, b) === scoring.tiebreakAt + 1 && Math.min(a, b) === scoring.tiebreakAt;
    wrap.style.display = show ? 'flex' : 'none';
    if (!show) {
      document.getElementById(`tg_${matchId}_tb${index}_a`).value = '';
      document.getElementById(`tg_${matchId}_tb${index}_b`).value = '';
    }
  };

  window._editTournamentMatch = async function (tid, roundNum, bracketMatchId) {
    if (S.viewMode || !(await requireAdminPin('edit a tournament score'))) return;
    const tournament = S.data.tournaments.find((entry) => entry.id === tid);
    const round = tournament?.rounds.find((entry) => entry.roundNum === roundNum);
    const bracketMatch = round?.matches.find((entry) => entry.id === bracketMatchId);
    const match = S.data.matches.find((entry) => entry.id === bracketMatch?.matchRef);
    if (!tournament || !bracketMatch?.winner || !match) {
      toast('⚠️ This completed tournament match could not be found.');
      return;
    }

    const profile = SquashSports.getProfile(S.data.settings, tournament.sport_id || 'squash');
    const maxGames = tournament.format === 'bo5' ? 5 : tournament.format === 'single' ? 1 : 3;
    const winTarget = tournament.format === 'bo5' ? 3 : tournament.format === 'bo3' ? 2 : 1;
    const quickScore = !match.games?.length;
    const fields = quickScore
      ? `<div class="edit-team-grid">
          <div class="fg"><label for="tourEditScoreA">Team A wins</label><input id="tourEditScoreA" type="number" min="0" max="${winTarget}" value="${match.score_a}"></div>
          <div class="fg"><label for="tourEditScoreB">Team B wins</label><input id="tourEditScoreB" type="number" min="0" max="${winTarget}" value="${match.score_b}"></div>
        </div>`
      : `<div class="edit-game-list">${Array.from({ length: maxGames }, (_, index) => {
          const game = match.games[index] || {};
          const number = index + 1;
          return `<div class="edit-game-row ${profile.scoring.kind === 'sets' ? 'has-tiebreak' : ''}">
            <span>Game ${number}</span><input aria-label="Game ${number} team A score" id="tourEditGameA${number}" type="number" min="0" value="${game.a ?? ''}">
            <span>–</span><input aria-label="Game ${number} team B score" id="tourEditGameB${number}" type="number" min="0" value="${game.b ?? ''}">
            ${profile.scoring.kind === 'sets' ? `<input aria-label="Game ${number} tiebreak team A score" id="tourEditTbA${number}" type="number" min="0" placeholder="TB A" value="${game.tiebreak_a ?? ''}">
            <input aria-label="Game ${number} tiebreak team B score" id="tourEditTbB${number}" type="number" min="0" placeholder="TB B" value="${game.tiebreak_b ?? ''}">` : ''}
          </div>`;
        }).join('')}</div>`;
    openModal('Correct tournament score', `<div class="match-edit-form">
      <p class="edit-hint">${esc(tournament.name)} · Round ${roundNum} · ${esc(profile.name)}</p>
      <p class="edit-hint">${tParticipantDisplay(tournament, bracketMatch.p1, false)} vs ${tParticipantDisplay(tournament, bracketMatch.p2, false)}</p>
      <div class="slabel">Correct score</div>${fields}
      <p class="edit-hint">If the winner changes, all recorded later rounds are removed, the bracket is rebuilt, and ratings are replayed.</p>
      <div id="tourEditError" class="edit-error" role="alert"></div>
      <div class="row"><button class="btn btn-p" id="btnSaveTournamentScore">Save correction</button><button class="btn btn-ghost" id="btnCancelTournamentScore">Cancel</button></div>
    </div>`);
    document.getElementById('btnCancelTournamentScore').addEventListener('click', closeModal);
    document.getElementById('btnSaveTournamentScore').addEventListener('click', async () => {
      const errorEl = document.getElementById('tourEditError');
      const fail = (message) => { errorEl.textContent = message; };
      let games = [];
      let scoreA = 0;
      let scoreB = 0;
      if (quickScore) {
        scoreA = Number(document.getElementById('tourEditScoreA').value);
        scoreB = Number(document.getElementById('tourEditScoreB').value);
        if (!Number.isInteger(scoreA) || !Number.isInteger(scoreB) || scoreA < 0 || scoreB < 0 ||
            (scoreA !== winTarget && scoreB !== winTarget) || scoreA === scoreB) {
          return fail(`A quick score must show one side reaching ${winTarget}.`);
        }
      } else {
        for (let number = 1; number <= maxGames; number++) {
          const aText = document.getElementById(`tourEditGameA${number}`).value;
          const bText = document.getElementById(`tourEditGameB${number}`).value;
          if (!aText && !bText) {
            if (number <= winTarget) return fail(`Enter at least ${winTarget} game scores.`);
            break;
          }
          if (!aText || !bText) return fail(`Enter both scores for game ${number}.`);
          const a = Number(aText), b = Number(bText);
          if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return fail(`Game ${number} scores must be non-negative whole numbers.`);
          const game = { a, b };
          let gameWinner;
          if (profile.scoring.kind === 'sets') {
            const tbA = document.getElementById(`tourEditTbA${number}`).value;
            const tbB = document.getElementById(`tourEditTbB${number}`).value;
            const tiebreakA = tbA === '' ? undefined : Number(tbA);
            const tiebreakB = tbB === '' ? undefined : Number(tbB);
            const needsTiebreak = Math.max(a, b) === profile.scoring.tiebreakAt + 1 &&
              Math.min(a, b) === profile.scoring.tiebreakAt;
            if (!needsTiebreak && (tbA !== '' || tbB !== '')) return fail(`Game ${number} does not need a tiebreak.`);
            gameWinner = SquashSports.setWinner(a, b, tiebreakA, tiebreakB, profile.scoring);
            if (!gameWinner) return fail(`Game ${number} needs a valid set score and tiebreak, if required.`);
            if (Number.isInteger(tiebreakA) && Number.isInteger(tiebreakB)) {
              game.tiebreak_a = tiebreakA;
              game.tiebreak_b = tiebreakB;
            }
          } else {
            if (!SquashSports.isWinningRallyGame(a, b, profile.scoring)) return fail(`Game ${number} score is not valid for ${profile.name}.`);
            gameWinner = a > b ? 'a' : 'b';
          }
          games.push(game);
          if (gameWinner === 'a') scoreA++;
          else scoreB++;
          if (scoreA === winTarget || scoreB === winTarget) {
            const laterScores = Array.from({ length: maxGames - number }, (_, index) => number + index + 1)
              .some((gameNumber) => document.getElementById(`tourEditGameA${gameNumber}`).value || document.getElementById(`tourEditGameB${gameNumber}`).value);
            if (laterScores) return fail('Remove scores entered after the match was decided.');
            break;
          }
        }
        if (scoreA !== winTarget && scoreB !== winTarget) return fail(`One side must reach ${winTarget} games.`);
      }

      const winnerAfter = scoreA > scoreB ? bracketMatch.p1 : bracketMatch.p2;
      const changesWinner = winnerAfter !== bracketMatch.winner;
      if (!confirm(changesWinner
        ? 'This changes the winner. All recorded later-round matches will be removed and the bracket rebuilt. Those scores will need to be entered again. Continue?'
        : 'Save this score correction and recalculate later ratings?')) return;
      try {
        const winnerChanged = await correctTournamentMatch(tournament, roundNum, bracketMatch, match, {
          games,
          score_a: scoreA,
          score_b: scoreB,
        });
        closeModal();
        refreshAll();
        renderTournamentDetail(tournament.id);
        toast(winnerChanged ? 'Tournament bracket rebuilt; later rounds need new scores.' : 'Tournament score corrected and ratings recalculated.');
      } catch (error) {
        console.error('Tournament score correction failed:', error);
        closeModal();
        refreshAll();
        renderTournamentDetail(tournament.id);
        toast('⚠️ Correction saved locally; cloud sync failed: ' + error.message);
      }
    });
  };

  function renderTournamentDetail(tid) {
    const t = S.data.tournaments.find((x) => x.id === tid);
    const view = document.getElementById('tourDetailView'), listView = document.getElementById('tourListView');
    if (!t) { S.activeTournament = null; listView.style.display = ''; view.style.display = 'none'; renderTournamentList(); return; }
    listView.style.display = 'none'; view.style.display = '';
    const sportName = SquashSports.getProfile(S.data.settings, t.sport_id || 'squash').name;

    let html = `<div class="tour-detail-hdr"><button class="btn btn-ghost btn-sm" id="btnTourBack">← All Tournaments</button>${S.viewMode ? '' : `<button class="btn btn-danger btn-sm" id="btnTourDelete">Delete Tournament</button>`}</div>
      <h3 style="font-weight:900;font-size:1.2rem;margin-bottom:4px">${esc(t.name)}</h3>
      <p style="font-size:.78rem;color:var(--text-3);margin-bottom:16px">${esc(sportName)} · ${t.type === 'doubles' ? '🎾 Doubles' : '🏸 Singles'} · ${t.format.toUpperCase()} · ${t.participants.length} ${t.type === 'doubles' ? 'teams' : 'players'} · Started ${t.date_created} · Double Elimination — 2 losses and you're out</p>`;

    if (t.status === 'completed' && t.champion) {
      html += `<div class="tour-champion"><div class="tour-champion-lbl">🏆 Champion</div><div class="tour-champion-name">${tParticipantDisplay(t, t.champion, false)}</div>${t.runnerUp ? `<div style="margin-top:6px;font-size:.85rem;opacity:.75">Runner-up: ${tParticipantDisplay(t, t.runnerUp, false)}</div>` : ''}</div>`;
    }

    for (const round of t.rounds) {
      const isGF = round.matches.some((m) => m.isGrandFinal);
      const title = isGF ? (round.matches[0].gfGame === 2 ? '🔁 Grand Final — Bracket Reset' : '🏁 Grand Final') : `Round ${round.roundNum}`;
      html += `<div class="tround-wrap"><div class="tround-title">${title}</div>`;
      if (isGF) { html += renderTMatchesGroup(t, round.roundNum, round.matches); }
      else {
        const wM = round.matches.filter((m) => m.group === 'W'), lM = round.matches.filter((m) => m.group === 'L');
        html += `<div class="tgroups"><div class="tgroup tgroup-w"><div class="tgroup-hdr">⚔ Winners Bracket</div>${renderTMatchesGroup(t, round.roundNum, wM) || '<p style="color:var(--text-3);font-size:.78rem">—</p>'}</div><div class="tgroup tgroup-l"><div class="tgroup-hdr">💀 Losers Bracket</div>${renderTMatchesGroup(t, round.roundNum, lM) || '<p style="color:var(--text-3);font-size:.78rem">—</p>'}</div></div>`;
      }
      html += '</div>';
    }

    const elim = t.participants.filter((pt) => (t.losses[pt.id] || 0) >= 2);
    if (elim.length) {
      html += `<div class="card"><div class="card-title">☠️ Eliminated</div><div class="telim-list">${elim.map((pt) => `<div class="telim-row"><span class="te-x">✕✕</span> ${tParticipantDisplay(t, pt.id, false)}</div>`).join('')}</div></div>`;
    }

    view.innerHTML = html;
    document.getElementById('btnTourBack').addEventListener('click', () => { S.activeTournament = null; renderTournamentDetail(null); });
    document.getElementById('btnTourDelete')?.addEventListener('click', () => window._deleteTournament(t.id));

    if (!S.viewMode) {
      document.querySelectorAll('[data-play-match]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const mid = btn.dataset.playMatch, roundNum = parseInt(btn.dataset.round, 10);
          const maxG = t.format === 'bo5' ? 5 : t.format === 'bo3' ? 3 : 1, winT = t.format === 'bo5' ? 3 : t.format === 'bo3' ? 2 : 1;
          const err = document.getElementById('tmerr_' + mid); err.innerHTML = '';
          const profile = SquashSports.getProfile(S.data.settings, t.sport_id || 'squash');
          const games = [];
          let sa = 0, sb = 0;
          for (let i = 1; i <= maxG; i++) {
            const av = parseInt(document.getElementById(`tg_${mid}_${i}_a`)?.value, 10);
            const bv = parseInt(document.getElementById(`tg_${mid}_${i}_b`)?.value, 10);
            if (Number.isNaN(av) || Number.isNaN(bv)) {
              if (i <= winT) { err.innerHTML = `<p style="color:var(--danger);font-size:.74rem;margin-top:4px">Fill at least ${winT} ${profile.scoring.kind === 'sets' ? 'set' : 'game'} score${winT > 1 ? 's' : ''}.</p>`; return; }
              break;
            }
            if (profile.scoring.kind === 'sets') {
              const tieBreakA = parseInt(document.getElementById(`tg_${mid}_tb${i}_a`)?.value, 10);
              const tieBreakB = parseInt(document.getElementById(`tg_${mid}_tb${i}_b`)?.value, 10);
              const setWinner = SquashSports.setWinner(av, bv, tieBreakA, tieBreakB, profile.scoring);
              if (!setWinner) {
                err.innerHTML = `<p style="color:var(--danger);font-size:.74rem;margin-top:4px">Set ${i} needs a valid ${profile.scoring.gamesToWin}-game score; for ${profile.scoring.tiebreakAt + 1}–${profile.scoring.tiebreakAt}, enter a valid tiebreak score.</p>`;
                return;
              }
              const set = { a: av, b: bv };
              if (Math.max(av, bv) === profile.scoring.tiebreakAt + 1 && Math.min(av, bv) === profile.scoring.tiebreakAt) {
                set.tiebreak_a = tieBreakA;
                set.tiebreak_b = tieBreakB;
              }
              games.push(set);
              if (setWinner === 'a') sa++;
              else sb++;
            } else {
              if (!SquashSports.isWinningRallyGame(av, bv, profile.scoring)) {
                err.innerHTML = `<p style="color:var(--danger);font-size:.74rem;margin-top:4px">Game ${i} must reach ${profile.scoring.pointsToWin} and be won by ${profile.scoring.winBy}${profile.scoring.cap ? ` (maximum ${profile.scoring.cap})` : ''}.</p>`;
                return;
              }
              games.push({ a: av, b: bv });
              if (av > bv) sa++;
              else sb++;
            }
            if (sa === winT || sb === winT) {
              const hasExtraScores = Array.from({ length: maxG - i }, (_, index) => index + i + 1)
                .some((setIndex) => document.getElementById(`tg_${mid}_${setIndex}_a`)?.value || document.getElementById(`tg_${mid}_${setIndex}_b`)?.value);
              if (hasExtraScores) {
                err.innerHTML = '<p style="color:var(--danger);font-size:.74rem;margin-top:4px">Scores cannot include games after the match is decided.</p>';
                return;
              }
              break;
            }
          }
          if (sa !== winT && sb !== winT) { err.innerHTML = `<p style="color:var(--danger);font-size:.74rem;margin-top:4px">Winner must reach ${winT} ${profile.scoring.kind === 'sets' ? 'sets' : 'games'}. Current: ${sa}–${sb}.</p>`; return; }
          await playTournamentMatch(t.id, roundNum, mid, games, sa, sb);
          refreshAll();
          renderTournamentDetail(t.id);
        });
      });
    }
  }

  function renderTournamentCreateForm() {
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    const cs = S.tCreateState;
    const sel = document.getElementById('tAddPlayerSel');
    sel.innerHTML = '<option value="">— Add player —</option>' + S.data.players.filter((p) => !cs.singles.includes(p.id)).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    document.getElementById('tParticipantsList').innerHTML = cs.singles.map((pid) => `<span class="tour-pchip">${esc(getP(pid)?.name || '?')}<button data-rm-single="${pid}">×</button></span>`).join('') || '<span style="font-size:.78rem;color:var(--text-3)">No participants added yet (min 3).</span>';
    const usedPids = new Set(cs.teams.flatMap((tm) => [tm.p1, tm.p2].filter(Boolean)));
    const availP = S.data.players.filter((p) => !usedPids.has(p.id));
    for (const sid of ['tTeamP1', 'tTeamP2']) {
      document.getElementById(sid).innerHTML = '<option value="">— Select —</option>' + availP.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    }
    document.getElementById('tSoloPlayerSel').innerHTML = '<option value="">— Select player —</option>' + availP.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    document.getElementById('tTeamsList').innerHTML = cs.teams.map((tm, i) => `<span class="tour-pchip">${esc(getP(tm.p1)?.name || '?')}${tm.p2 ? ` &amp; ${esc(getP(tm.p2)?.name || '?')}` : ' (solo)'}<button data-rm-team="${i}">×</button></span>`).join('') || '<span style="font-size:.78rem;color:var(--text-3)">No teams added yet (min 2 entries).</span>';

    document.querySelectorAll('[data-rm-single]').forEach((b) => b.addEventListener('click', () => { cs.singles = cs.singles.filter((x) => x !== b.dataset.rmSingle); renderTournamentCreateForm(); }));
    document.querySelectorAll('[data-rm-team]').forEach((b) => b.addEventListener('click', () => { cs.teams.splice(parseInt(b.dataset.rmTeam, 10), 1); renderTournamentCreateForm(); }));
  }

  function renderTournaments() {
    if (!S.data.tournaments) S.data.tournaments = [];
    if (S.activeTournament) { renderTournamentDetail(S.activeTournament); }
    else {
      document.getElementById('tourListView').style.display = '';
      document.getElementById('tourDetailView').style.display = 'none';
      document.getElementById('tourCreateCard').style.display = S.viewMode ? 'none' : '';
      renderTournamentList();
      if (!S.viewMode) renderTournamentCreateForm();
    }
  }

  window._openTournament = function (tid) { S.activeTournament = tid; renderTournamentDetail(tid); };
  window._deleteTournament = async function (tid) {
    if (S.viewMode) return;
    const t = S.data.tournaments.find((x) => x.id === tid); if (!t) return;
    if (!(await requireAdminPin(`delete tournament "${t.name}"`))) return;
    const cnt = S.data.matches.filter((m) => m.tournament_id === tid).length;
    if (!confirm(`Delete tournament "${t.name}"? This also removes its ${cnt} recorded match${cnt !== 1 ? 'es' : ''} and reverses their ELO changes.`)) return;
    S.data.matches = S.data.matches.filter((m) => m.tournament_id !== tid);
    S.data.tournaments = S.data.tournaments.filter((x) => x.id !== tid);
    recalculateTournamentWins();
    S.activeTournament = null;
    recalcAll();
    await DB.deleteTournamentById(S.slug, S.name, tid, S.data);
    refreshAll();
  };

  /* ════ PROFILE / TOURNAMENT WIRING ════ */
  document.getElementById('btnProfileBack').addEventListener('click', () => { switchPage(S.profileReturn || 'home'); });
  document.getElementById('tTypeToggle').addEventListener('click', (e) => {
    if (!e.target.classList.contains('tgl-btn')) return;
    document.querySelectorAll('#tTypeToggle .tgl-btn').forEach((b) => b.classList.remove('on')); e.target.classList.add('on');
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    S.tCreateState.type = e.target.dataset.tt;
    document.getElementById('tSinglesPicker').style.display = S.tCreateState.type === 'doubles' ? 'none' : '';
    document.getElementById('tDoublesPicker').style.display = S.tCreateState.type === 'doubles' ? '' : 'none';
    renderTournamentCreateForm();
  });
  document.getElementById('tFmtToggle').addEventListener('click', (e) => {
    if (!e.target.classList.contains('tgl-btn')) return;
    document.querySelectorAll('#tFmtToggle .tgl-btn').forEach((b) => b.classList.remove('on')); e.target.classList.add('on');
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    S.tCreateState.format = e.target.dataset.tf;
  });
  document.getElementById('tAddPlayerBtn').addEventListener('click', () => {
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    const pid = document.getElementById('tAddPlayerSel').value;
    if (pid && !S.tCreateState.singles.includes(pid)) { S.tCreateState.singles.push(pid); renderTournamentCreateForm(); }
  });
  document.getElementById('tAddTeamBtn').addEventListener('click', () => {
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    const p1 = document.getElementById('tTeamP1').value, p2 = document.getElementById('tTeamP2').value;
    if (p1 && p2 && p1 !== p2) { S.tCreateState.teams.push({ p1, p2 }); renderTournamentCreateForm(); }
  });
  document.getElementById('tAddSoloBtn').addEventListener('click', () => {
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    const pid = document.getElementById('tSoloPlayerSel').value;
    if (pid) { S.tCreateState.teams.push({ p1: pid, p2: null }); renderTournamentCreateForm(); }
  });
  document.getElementById('btnCreateTournament').addEventListener('click', async () => {
    if (S.viewMode) return;
    if (!S.tCreateState) S.tCreateState = { type: 'singles', format: 'bo3', singles: [], teams: [] };
    const cs = S.tCreateState;
    const errEl = document.getElementById('tCreateError'); errEl.innerHTML = '';
    const name = document.getElementById('tNewName').value.trim();
    if (!name) { errEl.innerHTML = '<p style="color:var(--danger);font-size:.78rem;margin-top:6px">Enter a tournament name.</p>'; return; }
    let participants;
    if (cs.type === 'singles') {
      if (cs.singles.length < 3) { errEl.innerHTML = '<p style="color:var(--danger);font-size:.78rem;margin-top:6px">Add at least 3 participants.</p>'; return; }
      participants = cs.singles.map((pid) => ({ id: pid, players: [pid] }));
    } else {
      if (cs.teams.length < 2) { errEl.innerHTML = '<p style="color:var(--danger);font-size:.78rem;margin-top:6px">Add at least 2 team entries.</p>'; return; }
      participants = cs.teams.map((tm) => {
        const players = [tm.p1, tm.p2].filter(Boolean).sort();
        return { id: players.join(':'), players };
      });
    }
    const t = await createTournament(name, cs.type, cs.format, participants);
    document.getElementById('tNewName').value = '';
    S.tCreateState = { type: cs.type, format: cs.format, singles: [], teams: [] };
    S.activeTournament = t.id;
    renderTournamentDetail(t.id);
    renderTournamentList();
  });

  /* ════ PAGE ROUTERS ════ */
  function createMobilePillPickers() {
    document.querySelectorAll('.pill-nav').forEach((nav, index) => {
      const buttons = [...nav.querySelectorAll('.pill')];
      const key = ['ps', 'ss', 'ls'].find((name) => buttons[0]?.dataset[name] !== undefined);
      if (!key || !buttons.length) return;

      const wrap = document.createElement('div');
      wrap.className = 'mobile-pill-picker-wrap';
      const label = document.createElement('label');
      label.htmlFor = `mobilePillPicker${index}`;
      label.textContent = 'Section';
      const picker = document.createElement('select');
      picker.id = label.htmlFor;
      picker.dataset.pillPicker = key;
      buttons.forEach((button) => {
        const option = document.createElement('option');
        option.value = button.dataset[key];
        option.textContent = button.textContent.trim();
        picker.appendChild(option);
      });
      picker.value = buttons.find((button) => button.classList.contains('on'))?.dataset[key] || buttons[0].dataset[key];
      picker.addEventListener('change', () => {
        buttons.find((button) => button.dataset[key] === picker.value)?.click();
      });
      wrap.append(label, picker);
      nav.before(wrap);
    });
  }

  function syncMobilePillPicker(key, value) {
    const picker = document.querySelector(`.mobile-pill-picker-wrap select[data-pill-picker="${key}"]`);
    if (picker) picker.value = value;
  }

  function renderPlay() {
    ['record', 'matchups', 'sessions', 'tournaments'].forEach((s) => {
      const el = document.getElementById('ps-' + s); if (el) el.style.display = s === activePlaySec ? '' : 'none';
    });
    document.querySelectorAll('.pill[data-ps]').forEach((b) => b.classList.toggle('on', b.dataset.ps === activePlaySec));
    syncMobilePillPicker('ps', activePlaySec);
    if (activePlaySec === 'record') renderPendingBanners();
    else if (activePlaySec === 'matchups') renderMatchupsPage();
    else if (activePlaySec === 'sessions') renderSessions();
    else if (activePlaySec === 'tournaments') renderTournaments();
  }

  function renderStatsPage() {
    const all = ['history', 'rivals', 'road', 'prob', 'streaks', 'milestones', 'similar', 'momentum', 'consistency', 'formats'];
    all.forEach((s) => { const el = document.getElementById('ss-' + s); if (el) el.style.display = s === activeStatsSec ? '' : 'none'; });
    document.querySelectorAll('.pill[data-ss]').forEach((b) => b.classList.toggle('on', b.dataset.ss === activeStatsSec));
    syncMobilePillPicker('ss', activeStatsSec);
    if (activeStatsSec === 'history') renderHistory();
    else if (activeStatsSec === 'rivals') renderRivals();
    else if (activeStatsSec === 'road') renderRoad();
    else if (activeStatsSec === 'prob') renderProb();
    else if (activeStatsSec === 'streaks') renderStreaks();
    else if (activeStatsSec === 'milestones') renderMilestones();
    else if (activeStatsSec === 'similar') renderSimilarity();
    else if (activeStatsSec === 'momentum') renderMomentum();
    else if (activeStatsSec === 'consistency') renderConsistencyRankings();
    else if (activeStatsSec === 'formats') renderFormatBreakdown();
  }

  function renderLegendsPage() {
    const all = ['hof', 'throne', 'goat', 'awards', 'graveyard', 'h2h', 'teams'];
    all.forEach((s) => { const el = document.getElementById('ls-' + s); if (el) el.style.display = s === activeLegendsSec ? '' : 'none'; });
    document.querySelectorAll('.pill[data-ls]').forEach((b) => b.classList.toggle('on', b.dataset.ls === activeLegendsSec));
    syncMobilePillPicker('ls', activeLegendsSec);
    if (activeLegendsSec === 'hof') renderHoF();
    else if (activeLegendsSec === 'throne') renderThrone();
    else if (activeLegendsSec === 'goat') renderGOAT();
    else if (activeLegendsSec === 'awards') renderWeekly();
    else if (activeLegendsSec === 'graveyard') renderGraveyard();
    else if (activeLegendsSec === 'h2h') renderH2H(activeH2HType);
    else if (activeLegendsSec === 'teams') renderTeams();
  }

  /* ════ NAV + PILL WIRING ════ */
  document.querySelectorAll('.nav button,.bnav-btn').forEach((btn) => {
    if (btn.dataset.pg) btn.addEventListener('click', () => switchPage(btn.dataset.pg));
  });
  document.querySelectorAll('.pill[data-ps]').forEach((btn) => {
    btn.addEventListener('click', () => { activePlaySec = btn.dataset.ps; renderPlay(); });
  });
  document.querySelectorAll('.pill[data-ss]').forEach((btn) => {
    btn.addEventListener('click', () => { activeStatsSec = btn.dataset.ss; renderStatsPage(); });
  });
  document.querySelectorAll('.pill[data-ls]').forEach((btn) => {
    btn.addEventListener('click', () => { activeLegendsSec = btn.dataset.ls; renderLegendsPage(); });
  });
  document.querySelectorAll('[data-more-page]').forEach((btn) => {
    btn.addEventListener('click', () => switchPage(btn.dataset.morePage));
  });
  createMobilePillPickers();

  let touchHelpTimeout;
  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch' || !(event.target instanceof Element)) return;
    const helpTarget = event.target.closest('[title]');
    const description = helpTarget?.getAttribute('title')?.trim();
    if (!description) return;

    const helpToast = document.getElementById('touchHelpToast');
    helpToast.textContent = description;
    helpToast.classList.add('visible');
    clearTimeout(touchHelpTimeout);
    touchHelpTimeout = setTimeout(() => helpToast.classList.remove('visible'), 4000);
  });

  init();
})();
