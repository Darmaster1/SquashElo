'use server'

import prisma from '@/lib/db'
import { revalidatePath } from 'next/cache'

export async function getPlayers() {
  return await prisma.player.findMany({
    orderBy: {
      singlesElo: 'desc'
    }
  })
}

export async function getPlayerById(id: string) {
  return await prisma.player.findUnique({
    where: { id },
    include: {
      singlesMatchesWon: {
        include: {
          singlesLoser: true
        }
      },
      singlesMatchesLost: {
        include: {
          singlesWinner: true
        }
      }
    }
  })
}

export async function createPlayer(formData: FormData) {
  const name = formData.get('name') as string
  if (!name) return { error: 'Name is required' }
  
  try {
    await prisma.player.create({
      data: { name }
    })
    revalidatePath('/')
    return { success: true }
  } catch (e) {
    return { error: 'Could not create player (might already exist)' }
  }
}
