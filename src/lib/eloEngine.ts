export type MatchFormat = 'SINGLE' | 'BO3' | 'BO5'

interface PlayerStats {
  elo: number
  totalMatches: number
  currentStreak: number
}

interface MatchResult {
  winnerStats: PlayerStats
  loserStats: PlayerStats
  format: MatchFormat
  winnerGamesWon: number
  loserGamesWon: number
  shutouts: number // Count of 7-0 or 11-0 games won by the winner
}

export function calculateExpectedProbability(playerElo: number, opponentElo: number): number {
  return 1 / (1 + Math.pow(10, (opponentElo - playerElo) / 400))
}

function getKFactor(format: MatchFormat): number {
  switch (format) {
    case 'SINGLE':
      return 20
    case 'BO3':
      return 32
    case 'BO5':
      return 44
    default:
      return 20
  }
}

function getConfidenceMultiplier(totalMatches: number): number {
  if (totalMatches <= 10) return 1.5
  if (totalMatches <= 30) return 1.2
  return 1.0
}

export function calculateEloChange(result: MatchResult): { winnerChange: number; loserChange: number } {
  const { winnerStats, loserStats, format, winnerGamesWon, loserGamesWon, shutouts } = result
  
  const expectedWinnerProb = calculateExpectedProbability(winnerStats.elo, loserStats.elo)
  const expectedLoserProb = calculateExpectedProbability(loserStats.elo, winnerStats.elo)

  const baseK = getKFactor(format)
  
  const winnerK = baseK * getConfidenceMultiplier(winnerStats.totalMatches)
  const loserK = baseK * getConfidenceMultiplier(loserStats.totalMatches)

  let baseWinnerChange = winnerK * (1 - expectedWinnerProb)
  let baseLoserChange = loserK * (0 - expectedLoserProb) // Loser change is negative

  // Anti-Farming System
  const eloDiff = winnerStats.elo - loserStats.elo
  if (eloDiff >= 300) {
    baseWinnerChange = Math.min(baseWinnerChange, 2)
  }

  // Bonus Systems
  let bonus = 0

  // 1. Underdog Bonus
  if (eloDiff <= -50) {
    const diff = Math.abs(eloDiff)
    if (diff >= 200) bonus += 8
    else if (diff >= 150) bonus += 6
    else if (diff >= 100) bonus += 4
    else if (diff >= 50) bonus += 2
  }

  // 2. Dominance Bonus
  if (format === 'BO3') {
    if (winnerGamesWon === 2 && loserGamesWon === 0) bonus += 3
    else if (winnerGamesWon === 2 && loserGamesWon === 1) bonus += 1
  } else if (format === 'BO5') {
    if (winnerGamesWon === 3 && loserGamesWon === 0) bonus += 5
    else if (winnerGamesWon === 3 && loserGamesWon === 1) bonus += 3
    else if (winnerGamesWon === 3 && loserGamesWon === 2) bonus += 1
  }

  // 3. Shutout Bonus
  const shutoutBonus = Math.min(shutouts * 2, 4)
  bonus += shutoutBonus

  // 4. Streak Bonus (only if opponent is within 150 ELO, so eloDiff <= 150)
  if (eloDiff <= 150 && winnerStats.currentStreak >= 3) {
    const streak = winnerStats.currentStreak
    if (streak >= 10) bonus += 8
    else if (streak >= 7) bonus += 5
    else if (streak >= 5) bonus += 3
    else if (streak >= 3) bonus += 1
  }

  // Total Changes
  const finalWinnerChange = baseWinnerChange + bonus
  const finalLoserChange = baseLoserChange - (bonus * 0.5) // Losers lose half the bonus points as penalty

  return {
    winnerChange: Math.max(1, Math.round(finalWinnerChange)), // Minimum +1 for winning
    loserChange: Math.min(-1, Math.round(finalLoserChange)), // Minimum -1 for losing
  }
}
