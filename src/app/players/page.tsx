import { getPlayers } from '@/actions/playerActions'
import AddPlayerForm from '@/components/AddPlayerForm'
import Link from 'next/link'

export const dynamic = 'force-dynamic'

export default async function PlayersPage() {
  const players = await getPlayers()

  return (
    <div>
      <h1 className="gradient-text" style={{ marginBottom: '32px' }}>Player Database</h1>
      
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '24px' }}>
        <div>
          <div className="card">
            <h3 style={{ marginBottom: '16px' }}>Add New Player</h3>
            <AddPlayerForm />
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginBottom: '16px' }}>All Players</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {players.map((p: any) => (
              <Link 
                href={`/players/${p.id}`} 
                key={p.id}
                style={{ 
                  display: 'flex', 
                  justifyContent: 'space-between', 
                  padding: '12px 16px', 
                  background: 'rgba(255,255,255,0.02)', 
                  borderRadius: '8px',
                  textDecoration: 'none'
                }}
              >
                <span style={{ fontWeight: 600 }}>{p.name}</span>
                <span style={{ color: 'var(--text-muted)' }}>{Math.round(p.singlesElo)} ELO</span>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
