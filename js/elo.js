// Squash ELO — Deterministic ELO Engine, Provisional K, Breakdown & Matchup Generator
(function (global) {
  'use strict';

  const typeKey = (type) => (type === 'doubles' ? 'elo_d' : 'elo_s');
  const getPElo = (p, type) => (p ? (p[typeKey(type)] ?? 1000) : 1000);
  const kFactor = (fmt) => (fmt === 'bo5' ? 40 : fmt === 'bo3' ? 32 : 20);
  const expected = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));

  function ptDiffBonus(wPts, lPts) {
    const tot = wPts + lPts;
    if (!tot) return 0;
    return Math.round(Math.max(0, (wPts / tot - 0.5) * 20));
  }

  function isProvisional(player, type, threshold = 5) {
    if (!player) return false;
    const mp = type === 'doubles' ? (player.mp_d || 0) : (player.mp_s || 0);
    return mp < threshold;
  }

  function calcStreakFromMatches(matches, pid, type = null) {
    const ms = matches
      .filter(
        (m) =>
          (m.status || 'confirmed') === 'confirmed' &&
          (!type || m.type === type) &&
          [...m.team_a, ...m.team_b].includes(pid)
      )
      .sort(
        (a, b) =>
          new Date(a.date) - new Date(b.date) ||
          matches.indexOf(a) - matches.indexOf(b)
      );
    let str = 0;
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i];
      const onA = m.team_a.includes(pid);
      if ((onA && m.winner === 'a') || (!onA && m.winner === 'b')) str++;
      else break;
    }
    return str;
  }

  /**
   * Process a match against current confirmed player ratings.
   * Returns an immutable match record with elo_changes and transparent elo_breakdown.
   */
  function processMatch(raw, players, confirmedMatches, settings = {}) {
    const getP = (id) => players.find((p) => p.id === id);
    const mtype = raw.type;
    const ek = typeKey(mtype);
    const provEnabled = settings.provisional_enabled !== false;
    const provThreshold = (global.SQUASH_CONFIG && global.SQUASH_CONFIG.PROVISIONAL_MATCHES) || 5;

    const m = {
      id: raw.id,
      date: raw.date,
      type: mtype,
      format: raw.format,
      team_a: [...raw.team_a],
      team_b: [...raw.team_b],
      games: (raw.games || []).map((g) => ({ a: g.a, b: g.b })),
      score_a: raw.score_a,
      score_b: raw.score_b,
      winner: raw.score_a > raw.score_b ? 'a' : 'b',
      elo_key: ek,
      elo_changes: {},
      elo_breakdown: {},
      bonuses: {},
      total_pts: { a: 0, b: 0 },
      seven_nil_a: 0,
      seven_nil_b: 0,
      seven_nil_count: 0,
      point_diff_bonus: 0,
      status: raw.status || 'confirmed',
      confirmed_by: raw.confirmed_by || null,
      tournament_id: raw.tournament_id || null,
      tournament_round: raw.tournament_round || null,
    };

    let tA = 0,
      tB = 0,
      nilA = 0,
      nilB = 0;
    for (const g of m.games) {
      tA += g.a;
      tB += g.b;
      if (g.a === 7 && g.b === 0) nilA++;
      if (g.b === 7 && g.a === 0) nilB++;
    }
    m.total_pts = { a: tA, b: tB };
    m.seven_nil_a = nilA;
    m.seven_nil_b = nilB;

    const winA = m.winner === 'a';
    const winTeam = winA ? m.team_a : m.team_b;
    const winnerNils = winA ? nilA : nilB;
    m.seven_nil_count = winnerNils;
    const wPts = winA ? tA : tB;
    const lPts = winA ? tB : tA;
    const pdb = ptDiffBonus(wPts, lPts);
    m.point_diff_bonus = pdb;

    const avgA =
      m.team_a.reduce((s, id) => s + getPElo(getP(id), mtype), 0) / m.team_a.length;
    const avgB =
      m.team_b.reduce((s, id) => s + getPElo(getP(id), mtype), 0) / m.team_b.length;
    const wAvg = winA ? avgA : avgB;
    const lAvg = winA ? avgB : avgA;
    const underdogWon = wAvg < lAvg;
    const kBase = kFactor(m.format);

    const teamAHasProv = m.team_a.some((id) => isProvisional(getP(id), mtype, provThreshold));
    const teamBHasProv = m.team_b.some((id) => isProvisional(getP(id), mtype, provThreshold));

    for (const pid of [...m.team_a, ...m.team_b]) {
      const p = getP(pid);
      if (!p) continue;
      const pElo = p[ek] ?? 1000;
      const onA = m.team_a.includes(pid);
      const onWin = winTeam.includes(pid);
      const oppAvg = onWin ? lAvg : wAvg;
      const oppHasProv = onA ? teamBHasProv : teamAHasProv;
      const selfProv = isProvisional(p, mtype, provThreshold);

      // Provisional K-factor adjustment:
      // Newcomer calibrates faster (1.5x); established player vs newcomer is protected (0.6x)
      let kMult = 1;
      let provReason = 'Standard';
      if (provEnabled) {
        if (selfProv) {
          kMult = 1.5;
          provReason = 'Provisional player (1.5× K)';
        } else if (oppHasProv) {
          kMult = 0.6;
          provReason = 'vs Provisional opponent (0.6× K)';
        }
      }
      const kEff = Math.round(kBase * kMult);
      const expWin = expected(pElo, oppAvg);
      const baseDelta = kEff * ((onWin ? 1 : 0) - expWin);

      const isUD = onWin && underdogWon;
      const udBonus = isUD ? Math.min(Math.round(((oppAvg - pElo) / 100) * 5), 25) : 0;

      const streak = calcStreakFromMatches(confirmedMatches, pid, mtype);
      const strBonus = onWin && streak >= 2 ? streak * 3 : 0;
      const nilBonus = onWin ? winnerNils * 15 : 0;
      const marginDelta = onWin ? pdb : -pdb;

      const total = Math.round(baseDelta + udBonus + strBonus + nilBonus + marginDelta);

      m.elo_changes[pid] = total;
      m.bonuses[pid] = {
        underdog: isUD,
        streak: onWin && streak >= 2 ? streak : 0,
        seven_nil: onWin ? winnerNils : 0,
        pt_diff: pdb,
      };
      m.elo_breakdown[pid] = {
        kBase,
        kEff,
        kMult,
        provReason,
        selfProv,
        oppHasProv,
        playerEloBefore: pElo,
        oppEloAvg: Math.round(oppAvg),
        expectedPct: Math.round(expWin * 100),
        baseDelta: Math.round(baseDelta * 10) / 10,
        underdogBonus: udBonus,
        streakBonus: strBonus,
        nilBonus,
        marginDelta,
        total,
        isWin: onWin,
      };
    }

    return m;
  }

  function applyMatchToPlayers(m, players) {
    if ((m.status || 'confirmed') !== 'confirmed') return;
    const ek = m.elo_key || (m.type === 'doubles' ? 'elo_d' : 'elo_s');
    const isS = m.type === 'singles';
    for (const [pid, ch] of Object.entries(m.elo_changes || {})) {
      const p = players.find((x) => x.id === pid);
      if (!p) continue;
      p[ek] = (p[ek] ?? 1000) + ch;
      p.matches_played = (p.matches_played || 0) + 1;
      const won = m.winner === 'a' ? m.team_a.includes(pid) : m.team_b.includes(pid);
      if (won) p.wins = (p.wins || 0) + 1;
      else p.losses = (p.losses || 0) + 1;
      if (isS) {
        p.mp_s = (p.mp_s || 0) + 1;
        if (won) p.w_s = (p.w_s || 0) + 1;
        else p.l_s = (p.l_s || 0) + 1;
      } else {
        p.mp_d = (p.mp_d || 0) + 1;
        if (won) p.w_d = (p.w_d || 0) + 1;
        else p.l_d = (p.l_d || 0) + 1;
      }
    }
  }

  /**
   * Deterministically replay the entire immutable match ledger.
   * Pending or void matches are preserved in the list without affecting ratings.
   */
  function recalcAllData(data) {
    for (const p of data.players) {
      p.elo_s = 1000;
      p.elo_d = 1000;
      p.mp_s = 0;
      p.w_s = 0;
      p.l_s = 0;
      p.mp_d = 0;
      p.w_d = 0;
      p.l_d = 0;
      p.matches_played = 0;
      p.wins = 0;
      p.losses = 0;
    }
    const orig = new Map(data.matches.map((m, i) => [m.id, i]));
    const sorted = [...data.matches].sort(
      (a, b) => new Date(a.date) - new Date(b.date) || (orig.get(a.id) || 0) - (orig.get(b.id) || 0)
    );
    const confirmedHistory = [];
    const rebuilt = [];
    for (const raw of sorted) {
      const m = processMatch(raw, data.players, confirmedHistory, data.settings || {});
      if ((m.status || 'confirmed') === 'confirmed') {
        applyMatchToPlayers(m, data.players);
        confirmedHistory.push(m);
      }
      rebuilt.push(m);
    }
    data.matches = rebuilt;
    return data;
  }

  /**
   * Balanced Doubles Matchup Generator ("Who Plays Whom Next?")
   * Given 4+ selected players, finds the fairest 2v2 court pairings using Doubles ELO.
   */
  function generateBalancedDoubles(players, selectedIds) {
    const pool = selectedIds
      .map((id) => players.find((p) => p.id === id))
      .filter(Boolean);
    if (pool.length < 4) return [];

    const elo = (p) => p.elo_d ?? 1000;

    // For exactly 4 players, return all 3 distinct 2v2 splits ranked by fairness
    if (pool.length === 4) {
      const [a, b, c, d] = pool;
      const combos = [
        { teamA: [a, b], teamB: [c, d] },
        { teamA: [a, c], teamB: [b, d] },
        { teamA: [a, d], teamB: [b, c] },
      ];
      return combos
        .map((cItem) => {
          const avgA = (elo(cItem.teamA[0]) + elo(cItem.teamA[1])) / 2;
          const avgB = (elo(cItem.teamB[0]) + elo(cItem.teamB[1])) / 2;
          const diff = Math.abs(avgA - avgB);
          const winProbA = Math.round(expected(avgA, avgB) * 100);
          return {
            courts: [
              {
                court: 1,
                teamA: cItem.teamA,
                teamB: cItem.teamB,
                avgA: Math.round(avgA),
                avgB: Math.round(avgB),
                diff: Math.round(diff),
                winProbA,
                winProbB: 100 - winProbA,
              },
            ],
            sittingOut: [],
            totalDiff: Math.round(diff),
          };
        })
        .sort((x, y) => x.totalDiff - y.totalDiff);
    }

    // For 5+ players: generate balanced 4-player courts (greedy + pairwise swap optimization)
    const sorted = [...pool].sort((a, b) => elo(b) - elo(a));
    const numCourts = Math.floor(sorted.length / 4);
    const activeCount = numCourts * 4;

    // Try up to 4 different sitting-out rotations (or single if divisible by 4)
    const suggestions = [];
    const rotations = activeCount === sorted.length ? 1 : Math.min(4, sorted.length);

    for (let rot = 0; rot < rotations; rot++) {
      const rotated = [...sorted.slice(rot), ...sorted.slice(0, rot)];
      const active = rotated.slice(0, activeCount);
      const sittingOut = rotated.slice(activeCount);

      // Snake-seed into 4-player court buckets, then pick best 2v2 split per court
      const courts = [];
      let totalDiff = 0;
      for (let c = 0; c < numCourts; c++) {
        const four = [
          active[c],
          active[numCourts * 2 - 1 - c],
          active[numCourts * 2 + c],
          active[numCourts * 4 - 1 - c],
        ];
        const splits = generateBalancedDoubles(players, four.map((p) => p.id));
        const best = splits[0].courts[0];
        best.court = c + 1;
        courts.push(best);
        totalDiff += best.diff;
      }
      suggestions.push({ courts, sittingOut, totalDiff });
    }

    return suggestions.sort((a, b) => a.totalDiff - b.totalDiff);
  }

  global.SquashELO = {
    typeKey,
    getPElo,
    kFactor,
    expected,
    ptDiffBonus,
    isProvisional,
    calcStreakFromMatches,
    processMatch,
    applyMatchToPlayers,
    recalcAllData,
    generateBalancedDoubles,
  };
})(window);
