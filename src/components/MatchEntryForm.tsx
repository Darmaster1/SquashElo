'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { submitSinglesMatch } from '@/actions/matchActions'
import styles from './MatchEntryForm.module.css'
import { MatchFormat } from '@/lib/eloEngine'

export default function MatchEntryForm({ players }: { players: any[] }) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const [matchType, setMatchType] = useState('SINGLES')
  const [format, setFormat] = useState<MatchFormat>('BO3')
  const [tag, setTag] = useState('RANKED')

  // Singles State
  const [winnerId, setWinnerId] = useState('')
  const [loserId, setLoserId] = useState('')
  const [winnerGamesWon, setWinnerGamesWon] = useState(2)
  const [loserGamesWon, setLoserGamesWon] = useState(0)
  const [shutouts, setShutouts] = useState(0)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError('')
    setSuccess('')

    try {
      if (matchType === 'SINGLES') {
        if (!winnerId || !loserId) throw new Error("Select both players.")
        if (winnerId === loserId) throw new Error("Players must be different.")
        
        const res = await submitSinglesMatch({
          winnerId,
          loserId,
          format,
          winnerGamesWon,
          loserGamesWon,
          shutouts,
          tag
        })

        if (res.success) {
          setSuccess(`Match logged! Winner change: +${res.wChange} / Loser change: ${res.lChange}`)
          setTimeout(() => router.push('/'), 2000)
        }
      } else {
        throw new Error("Doubles not fully implemented in this demo yet.")
      }
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      {error && <div className={styles.error}>{error}</div>}
      {success && <div className={styles.success}>{success}</div>}

      <div className={styles.row}>
        <div className="input-group">
          <label>Match Type</label>
          <select value={matchType} onChange={e => setMatchType(e.target.value)}>
            <option value="SINGLES">Singles</option>
            <option value="DOUBLES" disabled>Doubles (Coming Soon)</option>
          </select>
        </div>
        <div className="input-group">
          <label>Format</label>
          <select value={format} onChange={e => setFormat(e.target.value as MatchFormat)}>
            <option value="SINGLE">Single Game</option>
            <option value="BO3">Best of 3</option>
            <option value="BO5">Best of 5</option>
          </select>
        </div>
        <div className="input-group">
          <label>Match Tag</label>
          <select value={tag} onChange={e => setTag(e.target.value)}>
            <option value="CASUAL">Casual (1x)</option>
            <option value="RANKED">Ranked (1.25x)</option>
            <option value="TOURNAMENT">Tournament (1.5x)</option>
          </select>
        </div>
      </div>

      <div className={styles.playersGrid}>
        <div className={styles.playerBox}>
          <h3 className={styles.winnerTitle}>Winner</h3>
          <div className="input-group">
            <label>Select Player</label>
            <select value={winnerId} onChange={e => setWinnerId(e.target.value)} required>
              <option value="">-- Choose Winner --</option>
              {players.map(p => <option key={p.id} value={p.id}>{p.name} (ELO: {Math.round(p.singlesElo)})</option>)}
            </select>
          </div>
          <div className="input-group">
            <label>Games Won</label>
            <input type="number" min="1" max="3" value={winnerGamesWon} onChange={e => setWinnerGamesWon(Number(e.target.value))} required />
          </div>
        </div>

        <div className={styles.playerBox}>
          <h3 className={styles.loserTitle}>Loser</h3>
          <div className="input-group">
            <label>Select Player</label>
            <select value={loserId} onChange={e => setLoserId(e.target.value)} required>
              <option value="">-- Choose Loser --</option>
              {players.map(p => <option key={p.id} value={p.id}>{p.name} (ELO: {Math.round(p.singlesElo)})</option>)}
            </select>
          </div>
          <div className="input-group">
            <label>Games Won</label>
            <input type="number" min="0" max="2" value={loserGamesWon} onChange={e => setLoserGamesWon(Number(e.target.value))} required />
          </div>
        </div>
      </div>

      <div className="input-group">
        <label>Shutouts (11-0 or 7-0 games)</label>
        <input type="number" min="0" max="5" value={shutouts} onChange={e => setShutouts(Number(e.target.value))} />
      </div>

      <button type="submit" className="btn btn-primary" style={{ width: '100%', marginTop: '12px' }} disabled={loading}>
        {loading ? 'Submitting...' : 'Submit Match Result'}
      </button>
    </form>
  )
}
