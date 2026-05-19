'use client'

import { useState } from 'react'
import { createPlayer } from '@/actions/playerActions'

export default function AddPlayerForm() {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setLoading(true)
    setError('')
    
    const formData = new FormData(e.currentTarget)
    const res = await createPlayer(formData)
    
    if (res.error) {
      setError(res.error)
    } else {
      (e.target as HTMLFormElement).reset()
    }
    
    setLoading(false)
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {error && <div style={{ color: '#f43f5e', fontSize: '14px' }}>{error}</div>}
      <div className="input-group">
        <label>Player Name</label>
        <input type="text" name="name" required placeholder="Enter name..." />
      </div>
      <button type="submit" className="btn btn-primary" disabled={loading}>
        {loading ? 'Adding...' : 'Add Player'}
      </button>
    </form>
  )
}
