// Tacticore — Persistent Cloud Database (Supabase) + Local Offline Fallback
(function (global) {
  'use strict';

  const DEFAULT_SETTINGS = {
    ...global.SquashSports.defaultSettings(),
    require_confirmation: false,
    provisional_enabled: true,
    fee_enabled: false,
    fee_label: 'Club / Tournament Entry',
    fee_amount_inr: 200,
    pro_unlocked: false,
  };

  function normalizeSettings(settings) {
    return global.SquashSports.mergeSettings({ ...DEFAULT_SETTINGS, ...(settings || {}) });
  }

  function defaultSettings() {
    return normalizeSettings();
  }

  let _client = null;
  let _realtimeChannel = null;
  let _clientLibraryPromise = null;

  function cfg() {
    return global.SQUASH_CONFIG || {};
  }

  function hasCloudConfig() {
    const c = cfg();
    return Boolean(
      c.SUPABASE_URL &&
        c.SUPABASE_ANON_KEY &&
        c.SUPABASE_URL.startsWith('http')
    );
  }

  function isCloudEnabled() {
    return Boolean(
      hasCloudConfig() &&
        global.supabase &&
        typeof global.supabase.createClient === 'function'
    );
  }

  function waitForClientLibrary() {
    if (!hasCloudConfig() || global.supabase) return Promise.resolve();
    const script = document.querySelector('script[data-supabase-client]');
    if (!script) return Promise.resolve();
    if (!_clientLibraryPromise) {
      _clientLibraryPromise = new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          resolve();
        };
        const timeoutId = setTimeout(finish, 4000);
        script.addEventListener('load', finish, { once: true });
        script.addEventListener('error', finish, { once: true });
      });
    }
    return _clientLibraryPromise;
  }

  async function checkCloudSetup() {
    await waitForClientLibrary();
    if (!hasCloudConfig()) {
      return { mode: 'local', ok: true, message: 'Cloud is not configured; groups will be saved on this device.' };
    }
    if (!isCloudEnabled()) {
      throw new Error('Supabase is configured, but its client library did not load. Check your connection and reload this page.');
    }
    const sb = getClient();
    await ensureAuthenticated(sb);
    const { error } = await sb.from('groups').select('slug').limit(1);
    if (error) throw new Error(`Supabase database check failed: ${error.message}`);
    const { error: playerSchemaError } = await sb.from('players').select('goals').limit(0);
    if (playerSchemaError) throw new Error(`Supabase player schema check failed: ${playerSchemaError.message}`);
    return { mode: 'cloud', ok: true, message: 'Cloud is ready. Anonymous sign-in and database access are working.' };
  }

  function getClient() {
    if (!isCloudEnabled()) return null;
    if (!_client) {
      _client = global.supabase.createClient(cfg().SUPABASE_URL, cfg().SUPABASE_ANON_KEY);
    }
    return _client;
  }

  async function ensureAuthenticated(sb) {
    const { data, error } = await sb.auth.getSession();
    if (error) throw new Error(`Could not check Supabase session: ${error.message}`);
    if (data.session) return;

    const { data: authData, error: authError } = await sb.auth.signInAnonymously();
    if (authError) throw new Error(`Could not sign in to Supabase: ${authError.message}`);
    if (!authData.session) throw new Error('Supabase did not create an authenticated session.');
  }

  async function sha256Hex(str) {
    if (!str) return null;
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ── Local Storage Cache Helpers ── */
  const storeKey = (slug) => 'sq_elo_' + slug;
  const creatorKey = (slug) => 'sq_elo_creator_' + slug;

  function isLocalCreator(slug) {
    return localStorage.getItem(creatorKey(slug)) === '1';
  }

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

  function removeGroupFromDevice(slug) {
    localStorage.removeItem(storeKey(slug));
    localStorage.removeItem(creatorKey(slug));
    const meta = getLocalGroups();
    delete meta[slug];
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
          settings: normalizeSettings(parsed.settings),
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
      settings: defaultSettings(),
      players: [],
      matches: [],
      tournaments: [],
      payments: [],
    };
  }

  /* ── Cloud Fetch & Hydrate ── */
  async function loadGroup(slug) {
    await waitForClientLibrary();
    const sb = getClient();
    if (!sb) {
      return {
        source: 'local',
        exists: Boolean(localStorage.getItem(storeKey(slug))),
        data: loadLocalSnapshot(slug),
        isCreator: isLocalCreator(slug),
        offlineFallback: hasCloudConfig(),
      };
    }

    let groupCreator = false;
    try {
      await ensureAuthenticated(sb);
      const { data: joined, error: joinError } = await sb.rpc('join_group', { p_slug: slug });
      if (joinError) throw new Error(joinError.message);
      if (!joined) {
        return { source: 'cloud', exists: false, data: loadLocalSnapshot(slug), isCreator: false };
      }
      const { data: sessionData, error: sessionError } = await sb.auth.getSession();
      if (sessionError) throw new Error(sessionError.message);
      if (!sessionData.session) throw new Error('Supabase session is missing after group join.');
      const { data: membership, error: membershipError } = await sb
        .from('group_members')
        .select('role')
        .eq('group_slug', slug)
        .eq('user_id', sessionData.session.user.id)
        .maybeSingle();
      if (membershipError) throw new Error(membershipError.message);
      groupCreator = membership?.role === 'owner';
      if (groupCreator) localStorage.setItem(creatorKey(slug), '1');
      else localStorage.removeItem(creatorKey(slug));
    } catch (error) {
      console.warn('Supabase group membership failed, using offline cache:', error.message);
      return { source: 'local', exists: Boolean(localStorage.getItem(storeKey(slug))), data: loadLocalSnapshot(slug), isCreator: isLocalCreator(slug), offlineFallback: true };
    }

    let grp, gErr;
    try {
      ({ data: grp, error: gErr } = await sb
        .from('groups')
        .select('*')
        .eq('slug', slug)
        .maybeSingle());
    } catch (error) {
      console.warn('Supabase group request failed, using offline cache:', error.message);
      return { source: 'local', exists: Boolean(localStorage.getItem(storeKey(slug))), data: loadLocalSnapshot(slug), isCreator: isLocalCreator(slug), offlineFallback: true };
    }

    if (!grp && !gErr) {
      // Group doesn't exist in cloud yet; check if there's local data we can show
      const local = loadLocalSnapshot(slug);
      return { source: 'cloud', exists: false, data: local, isCreator: false };
    }

    if (gErr) {
      console.warn('Supabase group load failed, using offline cache:', gErr.message);
      return { source: 'local', exists: Boolean(localStorage.getItem(storeKey(slug))), data: loadLocalSnapshot(slug), isCreator: isLocalCreator(slug), offlineFallback: true };
    }

    let pRes, mRes, tRes, payRes;
    try {
      [pRes, mRes, tRes, payRes] = await Promise.all([
        sb.from('players').select('*').eq('group_slug', slug).order('created_at', { ascending: true }),
        sb.from('matches').select('*').eq('group_slug', slug).order('date', { ascending: true }).order('created_at', { ascending: true }),
        sb.from('tournaments').select('*').eq('group_slug', slug).order('created_at', { ascending: false }),
        sb.from('payments').select('*').eq('group_slug', slug).order('created_at', { ascending: false }),
      ]);
    } catch (error) {
      console.warn('Supabase group data request failed, using offline cache:', error.message);
      return { source: 'local', exists: Boolean(localStorage.getItem(storeKey(slug))), data: loadLocalSnapshot(slug), isCreator: isLocalCreator(slug), offlineFallback: true };
    }
    const queryError = [pRes.error, mRes.error, tRes.error, payRes.error].find(Boolean);
    if (queryError) {
      console.warn('Supabase group data load failed, using offline cache:', queryError.message);
      return { source: 'local', exists: Boolean(localStorage.getItem(storeKey(slug))), data: loadLocalSnapshot(slug), isCreator: isLocalCreator(slug), offlineFallback: true };
    }

    const tournaments = (tRes.data || []).map((t) => ({
      id: t.id,
      name: t.name,
      sport_id: t.sport_id || 'squash',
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
      settings: normalizeSettings(grp.settings),
      players: pRes.data || [],
      matches: mRes.data || [],
      tournaments,
      payments: payRes.data || [],
    };

    saveLocalSnapshot(slug, grp.name, data);

    return { source: 'cloud', exists: true, data, isCreator: groupCreator };
  }

  async function createGroup(slug, name, adminPin = '') {
    await waitForClientLibrary();
    const admin_pin_hash = adminPin ? await sha256Hex(adminPin) : null;
    const initial = {
      name,
      admin_pin_hash,
      settings: defaultSettings(),
      players: [],
      matches: [],
      tournaments: [],
      payments: [],
    };

    const sb = getClient();
    if (hasCloudConfig() && !sb) {
      throw new Error('Supabase is configured, but its client library did not load. Check your connection and reload this page.');
    }
    if (sb) {
      await ensureAuthenticated(sb);
      const { error } = await sb.rpc('create_group', {
        p_slug: slug,
        p_name: name,
        p_admin_pin_hash: admin_pin_hash,
        p_settings: initial.settings,
      });
      if (error) {
        const failure = new Error(error.message);
        failure.code = error.code;
        throw failure;
      }
    }

    localStorage.setItem(creatorKey(slug), '1');
    saveLocalSnapshot(slug, name, initial);
    return initial;
  }

  async function updateGroupSettings(slug, name, settings, adminPinHash) {
    const sb = getClient();
    if (sb) {
      const patch = { settings };
      if (adminPinHash !== undefined) patch.admin_pin_hash = adminPinHash;
      const { data, error } = await sb.from('groups').update(patch).eq('slug', slug).select('slug').maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new Error('Only the group owner can update group settings.');
    }
    const cur = loadLocalSnapshot(slug);
    cur.settings = settings;
    if (adminPinHash !== undefined) cur.admin_pin_hash = adminPinHash;
    saveLocalSnapshot(slug, name, cur);
  }

  async function deleteGroup(slug) {
    const sb = getClient();
    if (sb) {
      const { data, error } = await sb.from('groups').delete().eq('slug', slug).select('slug').maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new Error('Only the group owner can delete this group.');
    }
    removeGroupFromDevice(slug);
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
        sport_ratings: player.sport_ratings || {},
        goals: player.goals || [],
        tournament_wins: player.tournament_wins ?? 0,
      };
      const { error } = await sb.from('players').insert(row);
      if (error) throw new Error(error.message);
    }
  }

  async function deletePlayerAndMatches(slug, pid) {
    const sb = getClient();
    if (sb) {
      // Matches referencing this player are filtered client-side and removed
      const { data: ms, error: matchQueryError } = await sb.from('matches').select('id,team_a,team_b').eq('group_slug', slug);
      if (matchQueryError) throw new Error(matchQueryError.message);
      const toDel = (ms || [])
        .filter((m) => [...(m.team_a || []), ...(m.team_b || [])].includes(pid))
        .map((m) => m.id);
      if (toDel.length) {
        const { error } = await sb.from('matches').delete().in('id', toDel);
        if (error) throw new Error(error.message);
      }
      const { error: playerError } = await sb.from('players').delete().eq('id', pid).eq('group_slug', slug);
      if (playerError) throw new Error(playerError.message);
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
        sport_ratings: p.sport_ratings || {},
        goals: p.goals || [],
        tournament_wins: p.tournament_wins ?? 0,
      }));
      const { error } = await sb.from('players').upsert(playerRows, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    }

    if (data.matches.length) {
      const matchRows = data.matches.map((m) => ({
        id: m.id,
        group_slug: slug,
        sport_id: m.sport_id || 'squash',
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
      const { error } = await sb.from('matches').upsert(matchRows, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    }
  }

  async function saveMatch(slug, name, match, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    const { error } = await sb.from('matches').upsert({
      id: match.id,
      group_slug: slug,
      sport_id: match.sport_id || 'squash',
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
    const { error } = await sb.from('matches').delete().eq('id', mid).eq('group_slug', slug);
    if (error) throw new Error(error.message);
    await syncRecalculatedState(slug, name, data);
  }

  async function deleteMatchesByIds(slug, name, mids, data) {
    saveLocalSnapshot(slug, name, data);
    if (!mids.length) return;
    const sb = getClient();
    if (!sb) return;
    const { error } = await sb.from('matches').delete().eq('group_slug', slug).in('id', mids);
    if (error) throw new Error(error.message);
  }

  async function saveTournament(slug, name, t, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    const { error } = await sb.from('tournaments').upsert({
      id: t.id,
      group_slug: slug,
      name: t.name,
      sport_id: t.sport_id || 'squash',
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
    const { error: matchError } = await sb.from('matches').delete().eq('tournament_id', tid).eq('group_slug', slug);
    if (matchError) throw new Error(matchError.message);
    const { error: tournamentError } = await sb.from('tournaments').delete().eq('id', tid).eq('group_slug', slug);
    if (tournamentError) throw new Error(tournamentError.message);
    await syncRecalculatedState(slug, name, data);
  }

  async function resetGroupCloud(slug, name) {
    const empty = {
      name,
      settings: defaultSettings(),
      players: [],
      matches: [],
      tournaments: [],
      payments: [],
    };
    const sb = getClient();
    if (sb) {
      const { error } = await sb.rpc('reset_group', { p_slug: slug, p_settings: empty.settings });
      if (error) throw new Error(error.message);
    }
    saveLocalSnapshot(slug, name, empty);
  }

  async function replaceAllGroupData(slug, name, data) {
    saveLocalSnapshot(slug, name, data);
    const sb = getClient();
    if (!sb) return;
    const { data: group, error: groupError } = await sb.from('groups').update({
      name: name || slug,
      admin_pin_hash: data.admin_pin_hash || null,
      settings: normalizeSettings(data.settings),
    }).eq('slug', slug).select('slug').maybeSingle();
    if (groupError) throw new Error(groupError.message);
    if (!group) throw new Error('Only the group owner can replace group data.');
    const { error: matchError } = await sb.from('matches').delete().eq('group_slug', slug);
    if (matchError) throw new Error(matchError.message);
    const { error: tournamentError } = await sb.from('tournaments').delete().eq('group_slug', slug);
    if (tournamentError) throw new Error(tournamentError.message);
    const { error: playerError } = await sb.from('players').delete().eq('group_slug', slug);
    if (playerError) throw new Error(playerError.message);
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
    defaultSettings,
    normalizeSettings,
    isCloudEnabled,
    hasCloudConfig,
    checkCloudSetup,
    getClient,
    sha256Hex,
    getLocalGroups,
    isLocalCreator,
    removeGroupFromDevice,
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
    deleteMatchesByIds,
    saveTournament,
    deleteTournamentById,
    resetGroupCloud,
    replaceAllGroupData,
    subscribeGroup,
  };
})(window);
