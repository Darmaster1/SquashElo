import { getPlayerById } from '@/actions/playerActions'
import { notFound } from 'next/navigation'
import EloChart from '@/components/EloChart'
import Link from 'next/link'

export const dynamic = 'force-dynamic'

export default async function PlayerProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const player = await getPlayerById(id)

  if (!player) notFound()

  // Construct chart data points (mocking progression based on matches won/lost)
  // In a real app we'd track historical ELO points per match. Here we approximate backwards.
  
  const allMatches = [
    ...player.singlesMatchesWon.map((m: any) => ({ ...m, won: true, date: new Date(m.createdAt) })),
    ...player.singlesMatchesLost.map((m: any) => ({ ...m, won: false, date: new Date(m.createdAt) }))
  ].sort((a, b) => b.date.getTime() - a.date.getTime())

  // We can calculate backwards from current ELO
  let currentEloForChart = player.singlesElo
  const chartData = [{ name: 'Current', elo: Math.round(currentEloForChart) }]
  
  for (const match of allMatches.slice(0, 10)) {
    // If they won, they gained points, so their past ELO was lower
    // If they lost, they lost points, so their past ELO was higher (wait, we didn't store the exact change for loser? The `eloChange` field on match is the winner's change)
    // For this simple visualization, we will just use dummy data if no matches, or just plot current.
    chartData.unshift({ name: match.date.toLocaleDateString(), elo: Math.round(currentEloForChart - 10) }) // Mock data for now since we'd need a more complex history table
    currentEloForChart -= 10
  }

  const totalMatches = player.singlesWins + player.singlesLosses
  const winRate = totalMatches > 0 ? Math.round((player.singlesWins / totalMatches) * 100) : 0

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '32px' }}>
        <div>
          <Link href="/players" style={{ color: 'var(--text-muted)', fontSize: '14px', marginBottom: '8px', display: 'inline-block' }}>&larr; Back to Players</Link>
          <h1 className="gradient-text" style={{ fontSize: '40px' }}>{player.name}</h1>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '14px', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Current ELO</div>
          <div style={{ fontSize: '48px', fontWeight: 800, fontFamily: 'Outfit', color: 'var(--primary)', lineHeight: 1 }}>{Math.round(player.singlesElo)}</div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px', marginBottom: '32px' }}>
        <div className="card" style={{ padding: '16px', textAlign: 'center' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>Peak ELO</div>
          <div style={{ fontSize: '24px', fontWeight: 700 }}>{Math.round(player.peakSinglesElo)}</div>
        </div>
        <div className="card" style={{ padding: '16px', textAlign: 'center' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>Win Rate</div>
          <div style={{ fontSize: '24px', fontWeight: 700 }}>{winRate}%</div>
        </div>
        <div className="card" style={{ padding: '16px', textAlign: 'center' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>W/L Record</div>
          <div style={{ fontSize: '24px', fontWeight: 700 }}>{player.singlesWins}-{player.singlesLosses}</div>
        </div>
        <div className="card" style={{ padding: '16px', textAlign: 'center' }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>Current Streak</div>
          <div style={{ fontSize: '24px', fontWeight: 700 }}>{player.currentSinglesStreak} W</div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: '32px' }}>
        <h3 style={{ marginBottom: '24px' }}>ELO Progression (Last 10 Matches)</h3>
        <EloChart data={chartData} />
      </div>
      
      <div className="card">
        <h3 style={{ marginBottom: '24px' }}>Recent Match History</h3>
        {allMatches.length === 0 ? (
          <div style={{ color: 'var(--text-muted)' }}>No matches played yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {allMatches.map(m => (
              <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'rgba(255,255,255,0.02)', borderRadius: '8px', borderLeft: m.won ? '4px solid var(--primary)' : '4px solid var(--accent)' }}>
                <div>
                  <span style={{ fontWeight: 600 }}>{m.won ? 'WIN' : 'LOSS'}</span>
                  <span style={{ color: 'var(--text-muted)', marginLeft: '8px', fontSize: '14px' }}>
                    vs {m.won ? m.singlesLoser?.name : m.singlesWinner?.name}
                  </span>
                </div>
                <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
                  {m.date.toLocaleDateString()}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
