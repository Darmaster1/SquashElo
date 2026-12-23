// Tacticore — Deterministic ELO Engine, Provisional K, Breakdown & Matchup Generator
(function (global) {
  'use strict';

  const typeKey = (type) => (type === 'doubles' ? 'elo_d' : 'elo_s');
  const defaultSport = (sportId) => sportId || 'squash';

  function ensureSportRating(player, sportId, type) {
    if (!player) return { elo: 1000, played: 0, wins: 0, losses: 0 };
    const sport = defaultSport(sportId);
    player.sport_ratings = player.sport_ratings || {};
    player.sport_ratings[sport] = player.sport_ratings[sport] || {};
    const legacy = sport === 'squash';
    const key = type === 'doubles' ? 'doubles' : 'singles';
    const eloKey = typeKey(type);
    const statPrefix = type === 'doubles' ? 'd' : 's';
    const current = player.sport_ratings[sport][key] || {};
    player.sport_ratings[sport][key] = {
      elo: current.elo ?? (legacy ? player[eloKey] : undefined) ?? 1000,
      played: current.played ?? (legacy ? player[`mp_${statPrefix}`] : undefined) ?? 0,
      wins: current.wins ?? (legacy ? player[`w_${statPrefix}`] : undefined) ?? 0,
      losses: current.losses ?? (legacy ? player[`l_${statPrefix}`] : undefined) ?? 0,
    };
    return player.sport_ratings[sport][key];
  }

  function getPElo(player, type, sportId = 'squash') {
    return ensureSportRating(player, sportId, type).elo;
  }

  function getTypeStats(player, type, sportId = 'squash') {
    return ensureSportRating(player, sportId, type);
  }

  function getStats(player, sportId = 'squash') {
    const singles = ensureSportRating(player, sportId, 'singles');
    const doubles = ensureSportRating(player, sportId, 'doubles');
    return {
      matches_played: singles.played + doubles.played,
      wins: singles.wins + doubles.wins,
      losses: singles.losses + doubles.losses,
    };
  }

  function getTotalStats(player) {
    const ratings = Object.values(player?.sport_ratings || {});
    return ratings.reduce((total, sport) => {
      for (const type of ['singles', 'doubles']) {
        const rating = sport[type] || {};
        total.matches_played += rating.played || 0;
        total.wins += rating.wins || 0;
        total.losses += rating.losses || 0;
      }
      return total;
    }, { matches_played: 0, wins: 0, losses: 0 });
  }

  const kFactor = (fmt, sportId = 'squash', settings = {}) => {
    const profile = global.SquashSports.getProfile(settings, defaultSport(sportId));
    const value = profile.kFactors?.[fmt];
    return Number.isFinite(Number(value)) && Number(value) > 0
      ? Number(value)
      : fmt === 'bo5' ? 40 : fmt === 'bo3' ? 32 : 20;
  };
  const expected = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));

  function ptDiffBonus(wPts, lPts) {
    const tot = wPts + lPts;
    if (!tot) return 0;
    return Math.round(Math.max(0, (wPts / tot - 0.5) * 20));
  }

  function isProvisional(player, type, threshold = 5, sportId = 'squash') {
    if (!player) return false;
    return getTypeStats(player, type, sportId).played < threshold;
  }

  function calcStreakFromMatches(matches, pid, type = null, sportId = null) {
    const ms = matches
      .filter(
        (m) =>
          (m.status || 'confirmed') === 'confirmed' &&
          (!sportId || defaultSport(m.sport_id) === sportId) &&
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
    const sportId = defaultSport(raw.sport_id);
    const sportProfile = global.SquashSports.getProfile(settings, sportId);
    const pointsToWin = raw.points_to_win || (raw.games || []).find((game) => Number.isInteger(game.points_to_win))?.points_to_win;
    const scoring = sportProfile.scoring.kind === 'rally-points' && Number.isInteger(pointsToWin)
      ? { ...sportProfile.scoring, pointsToWin }
      : sportProfile.scoring;
    const sportBonuses = sportProfile.bonuses || {};
    const ek = typeKey(mtype);
    const provEnabled = settings.provisional_enabled !== false;
    const provThreshold = (global.SQUASH_CONFIG && global.SQUASH_CONFIG.PROVISIONAL_MATCHES) || 5;

    const m = {
      id: raw.id,
      sport_id: sportId,
      date: raw.date,
      type: mtype,
      format: raw.format,
      team_a: [...raw.team_a],
      team_b: [...raw.team_b],
      games: (raw.games || []).map((g) => ({ ...g, ...(Number.isInteger(pointsToWin) ? { points_to_win: pointsToWin } : {}) })),
      points_to_win: scoring.kind === 'rally-points' ? scoring.pointsToWin : undefined,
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
      if (sportBonuses.sevenNil && g.a === 7 && g.b === 0) nilA++;
      if (sportBonuses.sevenNil && g.b === 7 && g.a === 0) nilB++;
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
    const pdb = sportBonuses.pointDiff ? ptDiffBonus(wPts, lPts) : 0;
    m.point_diff_bonus = pdb;
    const sweepTarget = m.format === 'bo5' ? 3 : m.format === 'bo3' ? 2 : 0;
    const sweepBonus = sweepTarget > 0 &&
      (winA ? m.score_a : m.score_b) === sweepTarget &&
      (winA ? m.score_b : m.score_a) === 0 ? 15 : 0;

    const avgA =
      m.team_a.reduce((s, id) => s + getPElo(getP(id), mtype, sportId), 0) / m.team_a.length;
    const avgB =
      m.team_b.reduce((s, id) => s + getPElo(getP(id), mtype, sportId), 0) / m.team_b.length;
    const wAvg = winA ? avgA : avgB;
    const lAvg = winA ? avgB : avgA;
    const underdogWon = wAvg < lAvg;
    const kBase = kFactor(m.format, sportId, settings);

    const teamAHasProv = m.team_a.some((id) => isProvisional(getP(id), mtype, provThreshold, sportId));
    const teamBHasProv = m.team_b.some((id) => isProvisional(getP(id), mtype, provThreshold, sportId));

    for (const pid of [...m.team_a, ...m.team_b]) {
      const p = getP(pid);
      if (!p) continue;
      const pElo = getPElo(p, mtype, sportId);
      const onA = m.team_a.includes(pid);
      const onWin = winTeam.includes(pid);
      const oppAvg = onWin ? lAvg : wAvg;
      const oppHasProv = onA ? teamBHasProv : teamAHasProv;
      const selfProv = isProvisional(p, mtype, provThreshold, sportId);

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

      const streak = calcStreakFromMatches(confirmedMatches, pid, mtype, sportId);
      const strBonus = onWin && streak >= 2 ? streak * 3 : 0;
      const nilBonus = sportBonuses.sevenNil && onWin ? winnerNils * 15 : 0;
      const marginDelta = onWin ? pdb : -pdb;
      const playerSweepBonus = onWin ? sweepBonus : 0;

      const total = Math.round(baseDelta + udBonus + strBonus + nilBonus + marginDelta + playerSweepBonus);

      m.elo_changes[pid] = total;
      m.bonuses[pid] = {
        underdog: isUD,
        streak: onWin && streak >= 2 ? streak : 0,
        seven_nil: onWin ? winnerNils : 0,
        pt_diff: pdb,
        sweep: playerSweepBonus,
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
        expectedScore: Math.round(expWin * 1000000) / 1000000,
        baseDelta: Math.round(baseDelta * 10) / 10,
        underdogBonus: udBonus,
        streakBonus: strBonus,
        nilBonus,
        marginDelta,
        sweepBonus: playerSweepBonus,
        total,
        isWin: onWin,
      };
    }

    return m;
  }

  function applyMatchToPlayers(m, players) {
    if ((m.status || 'confirmed') !== 'confirmed') return;
    const sportId = defaultSport(m.sport_id);
    const ratingType = m.type === 'doubles' ? 'doubles' : 'singles';
    for (const [pid, ch] of Object.entries(m.elo_changes || {})) {
      const p = players.find((x) => x.id === pid);
      if (!p) continue;
      const rating = ensureSportRating(p, sportId, ratingType);
      rating.elo += ch;
      const won = m.winner === 'a' ? m.team_a.includes(pid) : m.team_b.includes(pid);
      rating.played += 1;
      if (won) rating.wins += 1;
      else rating.losses += 1;
      const stats = getTotalStats(p);
      p.matches_played = stats.matches_played;
      p.wins = stats.wins;
      p.losses = stats.losses;
      if (sportId === 'squash') {
        const suffix = ratingType === 'doubles' ? 'd' : 's';
        p[typeKey(ratingType)] = rating.elo;
        p[`mp_${suffix}`] = rating.played;
        p[`w_${suffix}`] = rating.wins;
        p[`l_${suffix}`] = rating.losses;
      }
    }
  }

  /**
   * Deterministically replay the entire immutable match ledger.
   * Pending or void matches are preserved in the list without affecting ratings.
   */
  function recalcAllData(data) {
    const sports = new Set([
      ...(data.settings?.enabled_sports || []),
      ...data.matches.map((m) => defaultSport(m.sport_id)),
      'squash',
    ]);
    for (const p of data.players) {
      for (const id of Object.keys(p.sport_ratings || {})) sports.add(id);
    }
    for (const p of data.players) {
      p.sport_ratings = {};
      for (const id of sports) {
        p.sport_ratings[id] = {
          singles: { elo: 1000, played: 0, wins: 0, losses: 0 },
          doubles: { elo: 1000, played: 0, wins: 0, losses: 0 },
        };
      }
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
   * Given 3+ selected players, finds fair Doubles ELO pairings and rotates players out.
   */
  function generateBalancedDoubles(players, selectedIds, sportId = 'squash', recentMatches = []) {
    const pool = [...new Set(selectedIds)]
      .map((id) => players.find((p) => p.id === id))
      .filter(Boolean);
    if (pool.length < 3) return [];

    const elo = (p) => getPElo(p, 'doubles', sportId);
    const pairKey = (a, b) => [a, b].sort().join('|');
    const teammateCounts = new Map();
    const opponentCounts = new Map();
    const recent = recentMatches
      .filter((match) =>
        match.type === 'doubles' &&
        (match.status || 'confirmed') === 'confirmed' &&
        defaultSport(match.sport_id) === defaultSport(sportId)
      )
      .slice(-12);
    for (const match of recent) {
      for (const team of [match.team_a || [], match.team_b || []]) {
        if (team.length === 2) {
          const key = pairKey(team[0], team[1]);
          teammateCounts.set(key, (teammateCounts.get(key) || 0) + 1);
        }
      }
      for (const a of match.team_a || []) {
        for (const b of match.team_b || []) {
          const key = pairKey(a, b);
          opponentCounts.set(key, (opponentCounts.get(key) || 0) + 1);
        }
      }
    }

    const repeatStats = (teamA, teamB) => {
      const teammateRepeats =
        (teamA.length === 2 ? teammateCounts.get(pairKey(teamA[0].id, teamA[1].id)) || 0 : 0) +
        (teamB.length === 2 ? teammateCounts.get(pairKey(teamB[0].id, teamB[1].id)) || 0 : 0);
      let opponentRepeats = 0;
      for (const a of teamA) {
        for (const b of teamB) opponentRepeats += opponentCounts.get(pairKey(a.id, b.id)) || 0;
      }
      return {
        teammateRepeats,
        opponentRepeats,
        pairRepeats: teammateRepeats + opponentRepeats,
        repeatPenalty: Math.min(25, teammateRepeats * 18 + opponentRepeats * 5),
      };
    };

    if (pool.length === 3) {
      return pool
        .map((solo, soloIndex) => {
          const pair = pool.filter((_, index) => index !== soloIndex);
          const avgA = elo(solo);
          const avgB = (elo(pair[0]) + elo(pair[1])) / 2;
          const winProbA = Math.round(expected(avgA, avgB) * 100);
          const teamA = [solo];
          const teamB = pair;
          const repeats = repeatStats(teamA, teamB);
          const diff = Math.abs(avgA - avgB);
          return {
            courts: [{
              court: 1,
              teamA,
              teamB,
              avgA: Math.round(avgA),
              avgB: Math.round(avgB),
              diff: Math.round(diff),
              winProbA,
              winProbB: 100 - winProbA,
              ...repeats,
            }],
            sittingOut: [],
            totalDiff: Math.round(diff),
            ...repeats,
            fairnessScore: Math.round(diff) + repeats.repeatPenalty,
          };
        })
        .sort((a, b) => a.fairnessScore - b.fairnessScore || a.totalDiff - b.totalDiff);
    }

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
          const repeats = repeatStats(cItem.teamA, cItem.teamB);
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
                ...repeats,
              },
            ],
            sittingOut: [],
            totalDiff: Math.round(diff),
            ...repeats,
            fairnessScore: Math.round(diff) + repeats.repeatPenalty,
          };
        })
        .sort((x, y) => x.fairnessScore - y.fairnessScore || x.totalDiff - y.totalDiff);
    }

    // For 5+ players, use queue priority to rotate the players resting between rounds.
    const numCourts = Math.floor(pool.length / 4);
    const activeCount = numCourts * 4;

    // Keep the waitlist order for rotation, then ELO-seed players onto courts.
    const suggestions = [];
    const rotations = activeCount === pool.length ? 1 : pool.length;

    for (let rot = 0; rot < rotations; rot++) {
      const rotated = [...pool.slice(rot), ...pool.slice(0, rot)];
      const activeByQueue = rotated.slice(0, activeCount);
      const sittingOut = rotated.slice(activeCount);
      const active = [...activeByQueue].sort((a, b) => elo(b) - elo(a));
      const waitPenalty = sittingOut.reduce((sum, player) => sum + pool.length - pool.indexOf(player), 0);

      // Snake-seed into 4-player court buckets, then pick best 2v2 split per court
      const courts = [];
      let totalDiff = 0;
      let teammateRepeats = 0;
      let opponentRepeats = 0;
      let repeatPenalty = 0;
      for (let c = 0; c < numCourts; c++) {
        const four = [
          active[c],
          active[numCourts * 2 - 1 - c],
          active[numCourts * 2 + c],
          active[numCourts * 4 - 1 - c],
        ];
        const splits = generateBalancedDoubles(players, four.map((p) => p.id), sportId, recent);
        const best = splits[0].courts[0];
        best.court = c + 1;
        courts.push(best);
        totalDiff += best.diff;
        teammateRepeats += best.teammateRepeats || 0;
        opponentRepeats += best.opponentRepeats || 0;
        repeatPenalty += best.repeatPenalty || 0;
      }
      suggestions.push({
        courts,
        sittingOut,
        totalDiff,
        teammateRepeats,
        opponentRepeats,
        pairRepeats: teammateRepeats + opponentRepeats,
        repeatPenalty,
        waitPenalty,
        fairnessScore: totalDiff + repeatPenalty,
      });
    }

    return suggestions.sort((a, b) =>
      a.waitPenalty - b.waitPenalty ||
      a.fairnessScore - b.fairnessScore ||
      a.totalDiff - b.totalDiff
    );
  }

  global.SquashELO = {
    typeKey,
    ensureSportRating,
    getPElo,
    getTypeStats,
    getStats,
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
