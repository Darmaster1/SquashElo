import './globals.css'
import type { Metadata } from 'next'
import Navbar from '@/components/Navbar'

export const metadata: Metadata = {
  title: 'Squash ELO & Analytics',
  description: 'Professional Squash ELO Ranking and Match Analytics Platform',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>
        <Navbar />
        <main className="container" style={{ paddingTop: '100px', paddingBottom: '40px' }}>
          {children}
        </main>
      </body>
    </html>
  )
}
