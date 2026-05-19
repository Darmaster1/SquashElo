import { getPlayers } from '@/actions/playerActions'
import styles from './page.module.css'
import Link from 'next/link'
import { Trophy, TrendingUp, Flame, Target } from 'lucide-react'

export const dynamic = 'force-dynamic'

export default async function Home() {
  const players = await getPlayers()
  
  // Basic calculations for Power Rankings / Top Players
  const topPlayers = [...players].sort((a, b) => b.singlesElo - a.singlesElo).slice(0, 5)
  const topStreaks = [...players].sort((a, b) => b.currentSinglesStreak - a.currentSinglesStreak).slice(0, 5)
  
  return (
    <div className={styles.dashboard}>
      <header className={styles.header}>
        <div>
          <h1 className="gradient-text">Dashboard</h1>
          <p className={styles.subtitle}>Squash Analytics & Global Rankings</p>
        </div>
      </header>

      <div className={styles.grid}>
        {/* Power Rankings */}
        <section className={`card ${styles.mainCard}`}>
          <div className={styles.cardHeader}>
            <div className={styles.cardTitle}>
              <Trophy className={styles.iconGold} />
              <h2>Singles Power Rankings</h2>
            </div>
            <Link href="/leaderboards" className={styles.link}>View All</Link>
          </div>
          
          <div className={styles.table}>
            <div className={styles.tableHeader}>
              <span className={styles.rankCol}>#</span>
              <span className={styles.nameCol}>Player</span>
              <span className={styles.eloCol}>ELO</span>
              <span className={styles.winRateCol}>Win %</span>
            </div>
            {topPlayers.length === 0 ? (
              <div className={styles.empty}>No players yet.</div>
            ) : (
              topPlayers.map((p: any, i: number) => {
                const total = p.singlesWins + p.singlesLosses;
                const wr = total > 0 ? Math.round((p.singlesWins / total) * 100) : 0;
                
                return (
                  <Link href={`/players/${p.id}`} key={p.id} className={styles.tableRow}>
                    <span className={styles.rankCol}>{i + 1}</span>
                    <span className={styles.nameCol}>{p.name}</span>
                    <span className={styles.eloCol}>{Math.round(p.singlesElo)}</span>
                    <span className={styles.winRateCol}>{wr}%</span>
                  </Link>
                )
              })
            )}
          </div>
        </section>

        <div className={styles.sidebar}>
          {/* Hot Streaks */}
          <section className={`card ${styles.sideCard}`}>
            <div className={styles.cardHeader}>
              <div className={styles.cardTitle}>
                <Flame className={styles.iconFire} />
                <h3>Hot Streaks</h3>
              </div>
            </div>
            <div className={styles.list}>
              {topStreaks.filter((p: any) => p.currentSinglesStreak >= 2).length === 0 ? (
                 <div className={styles.empty}>No active streaks.</div>
              ) : (
                topStreaks.filter((p: any) => p.currentSinglesStreak >= 2).map((p: any) => (
                  <div key={p.id} className={styles.listItem}>
                    <span>{p.name}</span>
                    <span className={styles.badgeFire}>{p.currentSinglesStreak} W</span>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Quick Stats */}
          <section className={`card ${styles.sideCard}`}>
             <div className={styles.cardHeader}>
              <div className={styles.cardTitle}>
                <Target className={styles.iconBlue} />
                <h3>System Overview</h3>
              </div>
            </div>
            <div className={styles.statsGrid}>
              <div className={styles.statBox}>
                <span className={styles.statLabel}>Total Players</span>
                <span className={styles.statValue}>{players.length}</span>
              </div>
              <div className={styles.statBox}>
                <span className={styles.statLabel}>Matches Played</span>
                <span className={styles.statValue}>
                  {players.reduce((sum: number, p: any) => sum + p.totalSinglesMatches, 0) / 2}
                </span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
