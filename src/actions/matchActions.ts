'use server'

import prisma from '@/lib/db'
import { calculateEloChange, MatchFormat } from '@/lib/eloEngine'
import { revalidatePath } from 'next/cache'

export async function submitSinglesMatch(data: {
  winnerId: string
  loserId: string
  format: MatchFormat
  winnerGamesWon: number
  loserGamesWon: number
  shutouts: number
  tag: string
}) {
  const winner = await prisma.player.findUnique({ where: { id: data.winnerId } })
  const loser = await prisma.player.findUnique({ where: { id: data.loserId } })

  if (!winner || !loser) throw new Error("Players not found")

  // Calculate ELO Changes
  const { winnerChange, loserChange } = calculateEloChange({
    format: data.format,
    winnerGamesWon: data.winnerGamesWon,
    loserGamesWon: data.loserGamesWon,
    shutouts: data.shutouts,
    winnerStats: {
      elo: winner.singlesElo,
      totalMatches: winner.totalSinglesMatches,
      currentStreak: winner.currentSinglesStreak,
    },
    loserStats: {
      elo: loser.singlesElo,
      totalMatches: loser.totalSinglesMatches,
      currentStreak: loser.currentSinglesStreak,
    }
  })

  // Tag modifiers
  let wChange = winnerChange
  let lChange = loserChange
  if (data.tag === 'RANKED') { wChange *= 1.25; lChange *= 1.25 }
  if (data.tag === 'TOURNAMENT') { wChange *= 1.5; lChange *= 1.5 }

  wChange = Math.round(wChange)
  lChange = Math.round(lChange)

  // Update Database
  await prisma.$transaction(async (tx: any) => {
    // 1. Create Match
    await tx.match.create({
      data: {
        matchType: 'SINGLES',
        format: data.format,
        tag: data.tag,
        winnerId: winner.id,
        loserId: loser.id,
        winnerGamesWon: data.winnerGamesWon,
        loserGamesWon: data.loserGamesWon,
        eloChange: wChange,
      }
    })

    // 2. Update Winner
    await tx.player.update({
      where: { id: winner.id },
      data: {
        singlesElo: winner.singlesElo + wChange,
        peakSinglesElo: Math.max(winner.peakSinglesElo, winner.singlesElo + wChange),
        totalSinglesMatches: winner.totalSinglesMatches + 1,
        singlesWins: winner.singlesWins + 1,
        currentSinglesStreak: winner.currentSinglesStreak + 1,
        longestSinglesStreak: Math.max(winner.longestSinglesStreak, winner.currentSinglesStreak + 1),
        shutoutCount: winner.shutoutCount + data.shutouts
      }
    })

    // 3. Update Loser
    await tx.player.update({
      where: { id: loser.id },
      data: {
        singlesElo: Math.max(0, loser.singlesElo + lChange),
        totalSinglesMatches: loser.totalSinglesMatches + 1,
        singlesLosses: loser.singlesLosses + 1,
        currentSinglesStreak: 0
      }
    })
  })

  revalidatePath('/')
  return { success: true, wChange, lChange }
}
