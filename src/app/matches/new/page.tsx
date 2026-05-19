import { getPlayers } from '@/actions/playerActions'
import MatchEntryForm from '@/components/MatchEntryForm'

export const dynamic = 'force-dynamic'

export default async function NewMatchPage() {
  const players = await getPlayers()

  return (
    <div>
      <h1 className="gradient-text" style={{ marginBottom: '8px' }}>Log Match</h1>
      <p style={{ color: 'var(--text-muted)', marginBottom: '32px' }}>
        Record a new Singles or Doubles match. ELO will be calculated automatically based on format and modifiers.
      </p>

      <div className="card">
        <MatchEntryForm players={players} />
      </div>
    </div>
  )
}
