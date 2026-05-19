import { getPlayers } from '@/actions/playerActions'

export const dynamic = 'force-dynamic'

export default async function LeaderboardsPage() {
  const players = await getPlayers()

  const singlesRankings = [...players].sort((a, b) => b.singlesElo - a.singlesElo)
  const streakRankings = [...players].sort((a, b) => b.currentSinglesStreak - a.currentSinglesStreak).slice(0, 10)
  
  return (
    <div>
      <h1 className="gradient-text" style={{ marginBottom: '32px' }}>Global Leaderboards</h1>
      
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '32px' }}>
        <div className="card">
          <h2 style={{ marginBottom: '24px' }}>Singles Rankings</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '40px 1fr 100px 100px 100px', padding: '12px 16px', color: 'var(--text-muted)', fontSize: '13px', textTransform: 'uppercase', borderBottom: '1px solid var(--surface-border)' }}>
              <span>#</span>
              <span>Player</span>
              <span>ELO</span>
              <span>Peak</span>
              <span>W/L</span>
            </div>
            {singlesRankings.map((p: any, i: number) => (
              <div key={p.id} style={{ display: 'grid', gridTemplateColumns: '40px 1fr 100px 100px 100px', padding: '12px 16px', background: 'rgba(255,255,255,0.02)', borderRadius: '8px', alignItems: 'center' }}>
                <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>{i + 1}</span>
                <span style={{ fontWeight: 600 }}>{p.name}</span>
                <span style={{ color: 'var(--primary)', fontFamily: 'monospace', fontWeight: 600, fontSize: '16px' }}>{Math.round(p.singlesElo)}</span>
                <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace' }}>{Math.round(p.peakSinglesElo)}</span>
                <span style={{ color: 'var(--text-muted)' }}>{p.singlesWins} - {p.singlesLosses}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
