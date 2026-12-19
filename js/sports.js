(function (global) {
  'use strict';

  const BASE_K_FACTORS = { single: 20, bo3: 32, bo5: 40 };
  const SPORTS = {
    squash: {
      id: 'squash',
      name: 'Squash',
      defaultFormat: 'bo5',
      scoring: { kind: 'rally-points', pointsToWin: 11, winBy: 2 },
      bonuses: { pointDiff: true, sevenNil: true },
    },
    badminton: {
      id: 'badminton',
      name: 'Badminton',
      defaultFormat: 'bo3',
      scoring: { kind: 'rally-points', pointsToWin: 21, winBy: 2, cap: 30 },
      bonuses: {},
    },
    pickleball: {
      id: 'pickleball',
      name: 'Pickleball',
      defaultFormat: 'bo3',
      scoring: { kind: 'rally-points', pointsToWin: 11, winBy: 2 },
      bonuses: {},
    },
    'table-tennis': {
      id: 'table-tennis',
      name: 'Table Tennis',
      defaultFormat: 'bo5',
      scoring: { kind: 'rally-points', pointsToWin: 11, winBy: 2 },
      bonuses: {},
    },
    padel: {
      id: 'padel',
      name: 'Padel',
      defaultFormat: 'bo3',
      scoring: {
        kind: 'sets',
        gamesToWin: 6,
        setWinBy: 2,
        tiebreakAt: 6,
        tiebreakPoints: 7,
        tiebreakWinBy: 2,
        deuceRule: 'advantage',
      },
      bonuses: {},
    },
    tennis: {
      id: 'tennis',
      name: 'Tennis',
      defaultFormat: 'bo3',
      scoring: {
        kind: 'sets',
        gamesToWin: 6,
        setWinBy: 2,
        tiebreakAt: 6,
        tiebreakPoints: 7,
        tiebreakWinBy: 2,
        deuceRule: 'advantage',
      },
      bonuses: {},
    },
    racquetball: {
      id: 'racquetball',
      name: 'Racquetball',
      defaultFormat: 'bo3',
      scoring: { kind: 'rally-points', pointsToWin: 15, winBy: 1 },
      bonuses: {},
    },
  };

  function defaultProfiles() {
    return Object.fromEntries(
      Object.entries(SPORTS).map(([id, sport]) => [
        id,
        {
          ...sport,
          scoring: { ...sport.scoring },
          bonuses: { ...sport.bonuses },
          kFactors: { ...BASE_K_FACTORS },
        },
      ])
    );
  }

  function defaultSettings() {
    return {
      enabled_sports: Object.keys(SPORTS),
      active_sport: 'squash',
      sport_profiles: defaultProfiles(),
    };
  }

  function mergeSettings(settings) {
    const defaults = defaultSettings();
    const current = settings || {};
    const profiles = { ...defaults.sport_profiles };

    for (const [id, profile] of Object.entries(current.sport_profiles || {})) {
      const base = profiles[id] || {
        id,
        name: profile.name || id,
        defaultFormat: 'bo3',
        scoring: { kind: 'rally-points', pointsToWin: 11, winBy: 2 },
        bonuses: {},
        kFactors: { ...BASE_K_FACTORS },
      };
      profiles[id] = {
        ...base,
        ...profile,
        scoring: { ...base.scoring, ...(profile.scoring || {}) },
        bonuses: { ...base.bonuses, ...(profile.bonuses || {}) },
        kFactors: { ...BASE_K_FACTORS, ...(profile.kFactors || {}) },
      };
    }

    const enabled = Array.isArray(current.enabled_sports)
      ? [...new Set(current.enabled_sports.filter((id) => profiles[id]))]
      : defaults.enabled_sports;
    if (!enabled.length) enabled.push('squash');

    return {
      ...defaults,
      ...current,
      enabled_sports: enabled,
      active_sport: enabled.includes(current.active_sport) ? current.active_sport : enabled[0],
      sport_profiles: profiles,
    };
  }

  function listEnabled(settings) {
    const merged = mergeSettings(settings);
    return merged.enabled_sports.map((id) => merged.sport_profiles[id]);
  }

  function getProfile(settings, id) {
    const merged = mergeSettings(settings);
    return merged.sport_profiles[id] || merged.sport_profiles.squash;
  }

  function isWinningRallyGame(a, b, scoring) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a === b) return false;
    const high = Math.max(a, b);
    const low = Math.min(a, b);
    if (scoring.cap && high > scoring.cap) return false;
    if (scoring.cap && high === scoring.cap) return low === scoring.cap - 1;
    return high >= scoring.pointsToWin && high - low >= scoring.winBy;
  }

  function setWinner(a, b, tieBreakA, tieBreakB, scoring) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a === b) return null;
    const high = Math.max(a, b);
    const low = Math.min(a, b);
    if (high > scoring.tiebreakAt + 1) return null;
    if (high === scoring.tiebreakAt + 1 && low === scoring.tiebreakAt) {
      if (!Number.isInteger(tieBreakA) || !Number.isInteger(tieBreakB) || tieBreakA === tieBreakB) return null;
      const tbHigh = Math.max(tieBreakA, tieBreakB);
      const tbLow = Math.min(tieBreakA, tieBreakB);
      if (tbHigh < scoring.tiebreakPoints || tbHigh - tbLow < scoring.tiebreakWinBy) return null;
      const tieBreakWinner = tieBreakA > tieBreakB ? 'a' : 'b';
      return (a > b ? 'a' : 'b') === tieBreakWinner ? tieBreakWinner : null;
    }
    if (
      (high === scoring.gamesToWin && high - low >= scoring.setWinBy) ||
      (high === scoring.tiebreakAt + 1 && low === scoring.tiebreakAt - 1 && high - low >= scoring.setWinBy)
    ) {
      return a > b ? 'a' : 'b';
    }
    return null;
  }

  global.SquashSports = {
    SPORTS,
    BASE_K_FACTORS,
    defaultProfiles,
    defaultSettings,
    mergeSettings,
    listEnabled,
    getProfile,
    isWinningRallyGame,
    setWinner,
  };
})(window);
