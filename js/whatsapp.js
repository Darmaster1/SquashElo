// Squash ELO — Zero-Cost WhatsApp Sharing (wa.me + Web Share API)
(function (global) {
  'use strict';

  function baseGroupUrl(slug, mode = '', extraParams = {}) {
    const p = new URLSearchParams();
    p.set('group', slug);
    if (mode) p.set('mode', mode);
    for (const [k, v] of Object.entries(extraParams)) {
      if (v) p.set(k, v);
    }
    return `${location.origin}${location.pathname}?${p.toString()}`;
  }

  async function shareTextOrWhatsApp(text, url) {
    const fullMessage = url && !text.includes(url) ? `${text}\n${url}` : text;
    const waUrl = `https://wa.me/?text=${encodeURIComponent(fullMessage)}`;

    // Open WhatsApp directly (wa.me works on both mobile WhatsApp & desktop WhatsApp Web)
    const win = window.open(waUrl, '_blank', 'noopener,noreferrer');
    if (!win && navigator.share) {
      try {
        await navigator.share({ text: fullMessage, url });
        return true;
      } catch (_) {}
    }
    return !!win;
  }

  function shareGroupInvite(slug, groupName, mode = 'view', customUrl = '') {
    const link = customUrl || baseGroupUrl(slug, mode === 'view' ? 'view' : '');
    const roleLabel = mode === 'view' ? 'View-Only Leaderboard' : 'Join & Log Matches';
    const text =
      `🏸 *${groupName}* — Squash ELO (${roleLabel})\n` +
      `Open the live ladder & stats:\n${link}`;
    return shareTextOrWhatsApp(text, link);
  }

  function shareMatchResult(slug, groupName, match, players) {
    const getName = (id) => players.find((p) => p.id === id)?.name || '?';
    const tA = match.team_a.map(getName).join(' & ');
    const tB = match.team_b.map(getName).join(' & ');
    const winner = match.winner === 'a' ? tA : tB;
    const scores = (match.games || []).length
      ? match.games.map((g) => `${g.a}-${g.b}`).join(', ')
      : `${match.score_a}-${match.score_b} sets`;

    const eloLines = Object.entries(match.elo_changes || {})
      .map(([pid, ch]) => `• ${getName(pid)}: ${ch > 0 ? '+' : ''}${ch}`)
      .join('\n');

    const isPending = match.status === 'pending';
    const link = isPending
      ? baseGroupUrl(slug, '', { confirm: match.id })
      : baseGroupUrl(slug);

    const header = isPending
      ? `⏳ *Match Logged (Needs Confirmation)* — ${groupName}`
      : `🏆 *Match Result* — ${groupName}`;

    const footer = isPending
      ? `\nTap to confirm this score:\n${link}`
      : `\nLive Leaderboard:\n${link}`;

    const text =
      `${header}\n` +
      `${tA} vs ${tB}\n` +
      `Winner: *${winner}* (${scores})\n` +
      `${isPending ? 'Projected ELO' : 'ELO Changes'}:\n${eloLines}` +
      footer;

    return shareTextOrWhatsApp(text, link);
  }

  function shareLeaderboard(slug, groupName, players, type = 'singles') {
    const ek = type === 'doubles' ? 'elo_d' : 'elo_s';
    const sorted = [...players].sort((a, b) => (b[ek] ?? 1000) - (a[ek] ?? 1000));
    const medals = ['🥇', '🥈', '🥉'];
    const lines = sorted.slice(0, 10).map((p, i) => {
      const prefix = medals[i] || `${i + 1}.`;
      return `${prefix} ${p.name} — *${p[ek] ?? 1000}*`;
    });
    const link = baseGroupUrl(slug);
    const title = type === 'doubles' ? 'Doubles' : 'Singles';
    const text =
      `🏆 *${groupName} — ${title} ELO Standings*\n\n` +
      lines.join('\n') +
      `\n\nFull stats & H2H:\n${link}`;
    return shareTextOrWhatsApp(text, link);
  }

  function shareMatchups(slug, groupName, suggestion) {
    const courtLines = suggestion.courts.map((c) => {
      const aNames = c.teamA.map((p) => p.name).join(' & ');
      const bNames = c.teamB.map((p) => p.name).join(' & ');
      return `🎾 *Court ${c.court}* (${c.winProbA}% vs ${c.winProbB}%)\n   ${aNames} (${c.avgA}) vs ${bNames} (${c.avgB})`;
    });
    const sit =
      suggestion.sittingOut && suggestion.sittingOut.length
        ? `\n🪑 Resting next: ${suggestion.sittingOut.map((p) => p.name).join(', ')}`
        : '';
    const link = baseGroupUrl(slug);
    const text =
      `⚖️ *Balanced Doubles Matchups* — ${groupName}\n\n` +
      courtLines.join('\n') +
      sit +
      `\n\nLog scores here:\n${link}`;
    return shareTextOrWhatsApp(text, link);
  }

  global.SquashWhatsApp = {
    baseGroupUrl,
    shareTextOrWhatsApp,
    shareGroupInvite,
    shareMatchResult,
    shareLeaderboard,
    shareMatchups,
  };
})(window);
