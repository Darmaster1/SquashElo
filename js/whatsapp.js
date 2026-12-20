// Tacticore — Zero-Cost WhatsApp Sharing (wa.me + Web Share API)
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
      `🏸 *${groupName}* — Tacticore (${roleLabel})\n` +
      `Open the live ladder & stats:\n${link}`;
    return shareTextOrWhatsApp(text, link);
  }

  function shareMatchResult(slug, groupName, match, players) {
    const getName = (id) => players.find((p) => p.id === id)?.name || '?';
    const tA = match.team_a.map(getName).join(' & ');
    const tB = match.team_b.map(getName).join(' & ');
    const winner = match.winner === 'a' ? tA : tB;
    const sportName = (match.sport_id || 'squash').split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
    const scores = (match.games || []).length
      ? match.games.map((g) => `${g.a}-${g.b}${Number.isInteger(g.tiebreak_a) ? ` (${g.tiebreak_a}-${g.tiebreak_b} TB)` : ''}`).join(', ')
      : `${match.score_a}-${match.score_b} sets`;

    const eloLines = Object.entries(match.elo_changes || {})
      .map(([pid, ch]) => `• ${getName(pid)}: ${ch > 0 ? '+' : ''}${ch}`)
      .join('\n');

    const isPending = match.status === 'pending';
    const link = isPending
      ? baseGroupUrl(slug, '', { confirm: match.id })
      : baseGroupUrl(slug);

    const header = isPending
      ? `⏳ *${sportName} Match Logged (Needs Confirmation)* — ${groupName}`
      : `🏆 *${sportName} Match Result* — ${groupName}`;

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

  function drawWrappedText(context, text, x, y, maxWidth, lineHeight) {
    const words = String(text).split(/\s+/);
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && context.measureText(next).width > maxWidth) {
        context.fillText(line, x, y);
        line = word;
        y += lineHeight;
      } else {
        line = next;
      }
    }
    if (line) context.fillText(line, x, y);
    return y;
  }

  async function createMatchCard(groupName, match, players) {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1350;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot create match images.');

    const getName = (id) => players.find((player) => player.id === id)?.name || 'Unknown player';
    const teamA = match.team_a.map(getName).join(' & ');
    const teamB = match.team_b.map(getName).join(' & ');
    const winningTeam = match.winner === 'a' ? teamA : teamB;
    const scores = (match.games || []).length
      ? match.games.map((game) => `${game.a}–${game.b}${Number.isInteger(game.tiebreak_a) ? ` (${game.tiebreak_a}–${game.tiebreak_b} TB)` : ''}`).join('   ·   ')
      : `${match.score_a}–${match.score_b}`;
    const changes = Object.entries(match.elo_changes || {});

    const gradient = context.createLinearGradient(0, 0, 1080, 1350);
    gradient.addColorStop(0, '#0e3d2a');
    gradient.addColorStop(1, '#165c3e');
    context.fillStyle = gradient;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = 'rgba(255,255,255,.07)';
    context.beginPath();
    context.arc(930, 110, 340, 0, Math.PI * 2);
    context.fill();
    context.beginPath();
    context.arc(60, 1270, 250, 0, Math.PI * 2);
    context.fill();

    context.fillStyle = '#d4f5e5';
    context.font = '800 34px system-ui, sans-serif';
    context.fillText('TACTICORE', 80, 105);
    context.fillStyle = 'rgba(255,255,255,.68)';
    context.font = '600 23px system-ui, sans-serif';
    context.fillText(`${String(match.sport_id || 'Racket sport').replace(/-/g, ' ').toUpperCase()}  ·  ${match.date}`, 80, 151);

    context.fillStyle = '#ffffff';
    context.font = '800 66px system-ui, sans-serif';
    context.fillText(match.status === 'pending' ? 'MATCH LOGGED' : 'MATCH RESULT', 80, 280);
    context.fillStyle = '#b7ebcf';
    context.font = '700 31px system-ui, sans-serif';
    drawWrappedText(context, groupName || 'Club match', 80, 340, 900, 40);

    context.fillStyle = 'rgba(255,255,255,.1)';
    context.beginPath();
    context.rect(60, 410, 960, 450);
    context.fill();
    context.fillStyle = '#b7ebcf';
    context.font = '700 24px system-ui, sans-serif';
    context.fillText('WINNER', 100, 475);
    context.fillStyle = '#ffffff';
    context.font = '800 47px system-ui, sans-serif';
    drawWrappedText(context, winningTeam, 100, 545, 870, 58);
    context.fillStyle = '#d4f5e5';
    context.font = '600 29px system-ui, sans-serif';
    drawWrappedText(context, `${teamA}  vs  ${teamB}`, 100, 665, 870, 40);
    context.fillStyle = '#ffffff';
    context.font = '800 46px system-ui, sans-serif';
    drawWrappedText(context, scores, 100, 775, 870, 55);

    context.fillStyle = 'rgba(255,255,255,.1)';
    context.beginPath();
    context.rect(60, 900, 960, 330);
    context.fill();
    context.fillStyle = '#b7ebcf';
    context.font = '700 24px system-ui, sans-serif';
    context.fillText(match.status === 'pending' ? 'PROJECTED ELO CHANGES' : 'ELO CHANGES', 100, 965);
    context.fillStyle = '#ffffff';
    context.font = '600 31px system-ui, sans-serif';
    changes.slice(0, 6).forEach(([pid, change], index) => {
      const column = index % 2;
      const row = Math.floor(index / 2);
      context.fillStyle = change >= 0 ? '#b7ebcf' : '#ffc4bc';
      context.fillText(`${getName(pid)}  ${change > 0 ? '+' : ''}${change}`, 100 + column * 460, 1030 + row * 60, 420);
    });

    context.fillStyle = 'rgba(255,255,255,.72)';
    context.font = '500 20px system-ui, sans-serif';
    context.fillText('Track your club ladder on Tacticore', 80, 1290);
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The browser could not export the match image.'));
      }, 'image/png');
    });
  }

  async function shareMatchCard(groupName, match, players) {
    const blob = await createMatchCard(groupName, match, players);
    const safeId = String(match.id || 'result').replace(/[^a-z0-9_-]/gi, '-');
    const filename = `tacticore-match-${safeId}.png`;
    if (typeof File === 'function' && navigator.share && navigator.canShare) {
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Tacticore match recap' });
        return 'shared';
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return 'downloaded';
  }

  function shareLeaderboard(slug, groupName, players, type = 'singles', sportId = 'squash', sportName = 'Racket Sport') {
    const ek = type === 'doubles' ? 'elo_d' : 'elo_s';
    const getElo = (player) => player.sport_ratings?.[sportId]?.[type]?.elo ?? (sportId === 'squash' ? player[ek] : undefined) ?? 1000;
    const sorted = [...players].sort((a, b) => getElo(b) - getElo(a));
    const medals = ['🥇', '🥈', '🥉'];
    const lines = sorted.slice(0, 10).map((p, i) => {
      const prefix = medals[i] || `${i + 1}.`;
      return `${prefix} ${p.name} — *${getElo(p)}*`;
    });
    const link = baseGroupUrl(slug);
    const title = type === 'doubles' ? 'Doubles' : 'Singles';
    const text =
      `🏆 *${groupName} — ${sportName} ${title} ELO Standings*\n\n` +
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
    shareMatchCard,
    shareLeaderboard,
    shareMatchups,
  };
})(window);
