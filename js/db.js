// Squash ELO — Persistent Cloud Database (Supabase) + Local Offline Fallback
(function (global) {
  'use strict';

  const DEFAULT_SETTINGS = {
    require_confirmation: false,
    provisional_enabled: true,
    fee_enabled: false,
    fee_label: 'Club / Tournament Entry',
    fee_amount_inr: 200,
    pro_unlocked: false,
  };

  let _client = null;
  let _realtimeChannel = null;

  function cfg() {
    return global.SQUASH_CONFIG || {};
  }

  function isCloudEnabled() {
    const c = cfg();
    return Boolean(
      c.SUPABASE_URL &&
        c.SUPABASE_ANON_KEY &&
        c.SUPABASE_URL.startsWith('http') &&
        global.supabase &&
        typeof global.supabase.createClient === 'function'
    );
  }

  function getClient() {
    if (!isCloudEnabled()) return null;
    if (!_client) {
      _client = global.supabase.createClient(cfg().SUPABASE_URL, cfg().SUPABASE_ANON_KEY);
    }
    return _client;
  }

  async function sha256Hex(str) {
    if (!str) return null;
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ── Local Storage Cache Helpers ── */
  const storeKey = (slug) => 'sq_elo_' + slug;

  function getLocalGroups() {
    try {
      return JSON.parse(localStorage.getItem('sq_elo_meta') || '{}');
    } catch (_) {
      return {};
    }
  }

  function saveLocalSnapshot(slug, name, data) {
    localStorage.setItem(storeKey(slug), JSON.stringify(data));
    const meta = getLocalGroups();
    meta[slug] = {
      name: name || slug,
      lastAccessed: new Date().toISOString(),
      playerCount: (data.players || []).length,
      matchCount: (data.matches || []).length,
    };
    localStorage.setItem('sq_elo_meta', JSON.stringify(meta));
  }

  function loadLocalSnapshot(slug) {
    const raw = localStorage.getItem(storeKey(slug));
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        return {
          name: parsed.name || getLocalGroups()[slug]?.name || slug,
          admin_pin_hash: parsed.admin_pin_hash || null,
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          players: parsed.players || [],
          matches: parsed.matches || [],
          tournaments: parsed.tournaments || [],
          payments: parsed.payments || [],
        };
      } catch (_) {}
    }
    return {
      name: slug,
      admin_pin_hash: null,
      settings: { ...DEFAULT_SETTINGS },
      players: [],
      matches: [],
      tournaments: [],
      payments: [],
    };
  }

  /* ── Cloud Fetch & Hydrate ── */
  async function loadGroup(slug) {
    const sb = getClient();
    if (!sb) {
      return { source: 'local', exists: Boolean(localStorage.getItem(storeKey(slug))), data: loadLocalSnapshot(slug) };
    }

    const { data: grp, error: gErr } = await sb
      .from('groups')
      .select('*')
      .eq('slug', slug)
      .maybeSingle();

    if (gErr) {
      console.warn('Supabase group load failed, using offline cache:', gErr.message);
      return { source: 'local', exists: true, data: loadLocalSnapshot(slug), offlineFallback: true };
    }

    if (!grp) {
      // Group doesn't exist in cloud yet; check if there's local data we can show
      const local = loadLocalSnapshot(slug);
      return { source: 'cloud', exists: false, data: local };
    }

    const [pRes, mRes, tRes, payRes] = await Promise.all([
      sb.from('players').select('*').eq('group_slug', slug).order('created_at', { ascending: true }),
      sb.from('matches').select('*').eq('group_slug', slug).order('date', { ascending: true }).order('created_at', { ascending: true }),
      sb.from('tournaments').select('*').eq('group_slug', slug).order('created_at', { ascending: false }),
      sb.from('payments').select('*').eq('group_slug', slug).order('created_at', { ascending: false }),
    ]);

    const tournaments = (tRes.data || []).map((t) => ({
      id: t.id,
      name: t.name,
      type: t.type,
      format: t.format,
      date_created: t.date_created,
      status: t.status,
      participants: t.participants || [],
      losses: t.losses || {},
      rounds: t.rounds || [],
      champion: t.champion || null,
      runnerUp: t.runner_up || null,
    }));

    const data = {
      name: grp.name,
      admin_pin_hash: grp.admin_pin_hash || null,
      settings: { ...DEFAULT_SETTINGS, ...(grp.settings || {}) },
      players: pRes.data || [],
      matches: mRes.data || [],
      tournaments,
      payments: payRes.data || [],
    };

    // Touch last_accessed silently
    sb.from('groups').update({ last_accessed: new Date().toISOString() }).eq('slug', slug).then(() => {});
    saveLocalSnapshot(slug, grp.name, data);

    return { source: 'cloud', exists: true, data };
  }

  async function createGroup(slug, name, adminPin = '') {
    const admin_pin_hash = adminPin ? await sha256Hex(adminPin) : null;
    const initial = {
      name,
      admin_pin_hash,
      settings: { ...DEFAULT_SETTINGS },
      players: [],
      matches: [],
      tournaments: [],
      payments: [],
    };

    const sb = getClient();
    if (sb) {
      const { error } = await sb.from('groups').upsert({
        slug,
        name,
        admin_pin_hash,
        settings: initial.settings,
      });
      if (error) throw new Error(error.message);
    }

    saveLocalSnapshot(slug, name, initial);
    return initial;
  }

  async function updateGroupSettings(slug, name, settings, adminPinHash) {
    const sb = getClient();
    if (sb) {
      const patch = { settings };
      if (adminPinHash !== undefined) patch.admin_pin_hash = adminPinHash;
      const { error } = await sb.from('groups').update(patch).eq('slug', slug);
      if (error) throw new Error(error.message);
    }
    const cur = loadLocalSnapshot(slug);
    cur.settings = settings;
    if (adminPinHash !== undefined) cur.admin_pin_hash = adminPinHash;
    saveLocalSnapshot(slug, name, cur);
  }

  async function deleteGroup(slug) {
    const sb = getClient();
    if (sb) {
      await sb.from('groups').delete().eq('slug', slug);
    }
    localStorage.removeItem(storeKey(slug));
    const meta = getLocalGroups();
    delete meta[slug];
    localStorage.setItem('sq_elo_meta', JSON.stringify(meta));
  }

  async function addPlayer(slug, player) {
    const sb = getClient();
    if (sb) {
      const row = {
        id: player.id,
        group_slug: slug,
        name: player.name,
        elo_s: player.elo_s ?? 1000,
        elo_d: player.elo_d ?? 1000,
        mp_s: player.mp_s ?? 0,
        w_s: player.w_s ?? 0,
        l_s: player.l_s ?? 0,
        mp_d: player.mp_d ?? 0,
        w_d: player.w_d ?? 0,
        l_d: player.l_d ?? 0,
        matches_played: player.matches_played ?? 0,
        wins: player.wins ?? 0,
        losses: player.losses ?? 0,
        tournament_wins: player.tournament_wins ?? 0,
      };
      const { error } = await sb.from('players').insert(row);
      if (error) throw new Error(error.message);
    }
  }

  async function deletePlayerAndMatches(slug, pid) {
    const sb = getClient();
    if (sb) {
      await sb.from('players').delete().eq('id', pid).eq('group_slug', slug);
      // Matches referencing this player are filtered client-side and removed
      const { data: ms } = await sb.from('matches').select('id,team_a,team_b').eq('group_slug', slug);
      const toDel = (ms || [])
        .filter((m) => [...(m.team_a || []), ...(m.team_b || [])].includes(pid))
        .map((m) => m.id);
      if (toDel.length) {
        await sb.from('matches').delete().in('id', toDel);
      }
    }
  }

  async function syncRecalculatedState(slug, name, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;

    if (data.players.length) {
      const playerRows = data.players.map((p) => ({
        id: p.id,
        group_slug: slug,
        name: p.name,
        elo_s: p.elo_s ?? 1000,
        elo_d: p.elo_d ?? 1000,
        mp_s: p.mp_s ?? 0,
        w_s: p.w_s ?? 0,
        l_s: p.l_s ?? 0,
        mp_d: p.mp_d ?? 0,
        w_d: p.w_d ?? 0,
        l_d: p.l_d ?? 0,
        matches_played: p.matches_played ?? 0,
        wins: p.wins ?? 0,
        losses: p.losses ?? 0,
        tournament_wins: p.tournament_wins ?? 0,
      }));
      await sb.from('players').upsert(playerRows, { onConflict: 'id' });
    }

    if (data.matches.length) {
      const matchRows = data.matches.map((m) => ({
        id: m.id,
        group_slug: slug,
        date: m.date,
        type: m.type,
        format: m.format,
        team_a: m.team_a,
        team_b: m.team_b,
        games: m.games || [],
        score_a: m.score_a,
        score_b: m.score_b,
        winner: m.winner,
        elo_key: m.elo_key || (m.type === 'doubles' ? 'elo_d' : 'elo_s'),
        elo_changes: m.elo_changes || {},
        elo_breakdown: m.elo_breakdown || {},
        bonuses: m.bonuses || {},
        total_pts: m.total_pts || { a: 0, b: 0 },
        seven_nil_a: m.seven_nil_a || 0,
        seven_nil_b: m.seven_nil_b || 0,
        seven_nil_count: m.seven_nil_count || 0,
        point_diff_bonus: m.point_diff_bonus || 0,
        status: m.status || 'confirmed',
        confirmed_by: m.confirmed_by || null,
        tournament_id: m.tournament_id || null,
        tournament_round: m.tournament_round || null,
      }));
      await sb.from('matches').upsert(matchRows, { onConflict: 'id' });
    }
  }

  async function saveMatch(slug, name, match, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    const { error } = await sb.from('matches').upsert({
      id: match.id,
      group_slug: slug,
      date: match.date,
      type: match.type,
      format: match.format,
      team_a: match.team_a,
      team_b: match.team_b,
      games: match.games || [],
      score_a: match.score_a,
      score_b: match.score_b,
      winner: match.winner,
      elo_key: match.elo_key,
      elo_changes: match.elo_changes,
      elo_breakdown: match.elo_breakdown || {},
      bonuses: match.bonuses,
      total_pts: match.total_pts,
      seven_nil_a: match.seven_nil_a || 0,
      seven_nil_b: match.seven_nil_b || 0,
      seven_nil_count: match.seven_nil_count || 0,
      point_diff_bonus: match.point_diff_bonus || 0,
      status: match.status || 'confirmed',
      confirmed_by: match.confirmed_by || null,
      tournament_id: match.tournament_id || null,
      tournament_round: match.tournament_round || null,
    });
    if (error) throw new Error(error.message);
    await syncRecalculatedState(slug, name, data);
  }

  async function deleteMatchById(slug, name, mid, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    await sb.from('matches').delete().eq('id', mid).eq('group_slug', slug);
    await syncRecalculatedState(slug, name, data);
  }

  async function saveTournament(slug, name, t, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    const { error } = await sb.from('tournaments').upsert({
      id: t.id,
      group_slug: slug,
      name: t.name,
      type: t.type,
      format: t.format,
      date_created: t.date_created,
      status: t.status,
      participants: t.participants,
      losses: t.losses,
      rounds: t.rounds,
      champion: t.champion || null,
      runner_up: t.runnerUp || null,
    });
    if (error) throw new Error(error.message);
  }

  async function deleteTournamentById(slug, name, tid, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    await sb.from('matches').delete().eq('tournament_id', tid).eq('group_slug', slug);
    await sb.from('tournaments').delete().eq('id', tid).eq('group_slug', slug);
    await syncRecalculatedState(slug, name, data);
  }

  async function resetGroupCloud(slug, name) {
    const empty = {
      name,
      settings: { ...DEFAULT_SETTINGS },
      players: [],
      matches: [],
      tournaments: [],
      payments: [],
    };
    saveLocalSnapshot(slug, name, empty);
    const sb = getClient();
    if (!sb) return;
    await sb.from('matches').delete().eq('group_slug', slug);
    await sb.from('tournaments').delete().eq('group_slug', slug);
    await sb.from('players').delete().eq('group_slug', slug);
  }

  async function replaceAllGroupData(slug, name, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    // Ensure group row exists
    await sb.from('groups').upsert({
      slug,
      name: name || slug,
      admin_pin_hash: data.admin_pin_hash || null,
      settings: data.settings || DEFAULT_SETTINGS,
    });
    await sb.from('matches').delete().eq('group_slug', slug);
    await sb.from('tournaments').delete().eq('group_slug', slug);
    await sb.from('players').delete().eq('group_slug', slug);
    await syncRecalculatedState(slug, name, data);
    for (const t of data.tournaments || []) {
      await saveTournament(slug, name, t, data);
    }
  }

  function subscribeGroup(slug, onRemoteUpdate) {
    const sb = getClient();
    if (!sb) return () => {};
    if (_realtimeChannel) {
      sb.removeChannel(_realtimeChannel);
      _realtimeChannel = null;
    }
    let timer = null;
    const debounced = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onRemoteUpdate(), 350);
    };

    _realtimeChannel = sb
      .channel('grp-' + slug)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'players', filter: `group_slug=eq.${slug}` }, debounced)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'matches', filter: `group_slug=eq.${slug}` }, debounced)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tournaments', filter: `group_slug=eq.${slug}` }, debounced)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments', filter: `group_slug=eq.${slug}` }, debounced)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'groups', filter: `slug=eq.${slug}` }, debounced)
      .subscribe();

    return () => {
      if (_realtimeChannel) {
        sb.removeChannel(_realtimeChannel);
        _realtimeChannel = null;
      }
    };
  }

  global.SquashDB = {
    DEFAULT_SETTINGS,
    isCloudEnabled,
    getClient,
    sha256Hex,
    getLocalGroups,
    saveLocalSnapshot,
    loadLocalSnapshot,
    loadGroup,
    createGroup,
    updateGroupSettings,
    deleteGroup,
    addPlayer,
    deletePlayerAndMatches,
    syncRecalculatedState,
    saveMatch,
    deleteMatchById,
    saveTournament,
    deleteTournamentById,
    resetGroupCloud,
    replaceAllGroupData,
    subscribeGroup,
  };
})(window);
