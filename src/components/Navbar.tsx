'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import styles from './Navbar.module.css'
import { Trophy, Activity, Users, PlusCircle } from 'lucide-react'

export default function Navbar() {
  const pathname = usePathname()

  const links = [
    { name: 'Dashboard', path: '/', icon: Activity },
    { name: 'Leaderboards', path: '/leaderboards', icon: Trophy },
    { name: 'Players', path: '/players', icon: Users },
  ]

  return (
    <nav className={styles.navbar}>
      <div className={styles.container}>
        <div className={styles.logo}>
          <Link href="/">
            SQUASH<span className={styles.highlight}>ELO</span>
          </Link>
        </div>

        <div className={styles.links}>
          {links.map((link) => {
            const Icon = link.icon
            const isActive = pathname === link.path
            return (
              <Link 
                key={link.path} 
                href={link.path}
                className={`${styles.navLink} ${isActive ? styles.active : ''}`}
              >
                <Icon size={18} />
                <span>{link.name}</span>
              </Link>
            )
          })}
        </div>

        <div className={styles.actions}>
          <Link href="/matches/new" className="btn btn-primary">
            <PlusCircle size={18} />
            Log Match
          </Link>
        </div>
      </div>
    </nav>
  )
}
