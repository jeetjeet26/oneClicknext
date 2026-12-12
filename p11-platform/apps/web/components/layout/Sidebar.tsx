'use client'

import Link from 'next/link'
import { P11Logo } from '@/components/ui/P11Logo'
import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { Menu, X, type LucideIcon } from 'lucide-react'
import { CommunitySwitcher } from './CommunitySwitcher'
import { currentSection, navigationGroups, type NavigationGroup } from './navigation'

function NavLink({
  href,
  label,
  icon: Icon,
  description,
  active,
}: {
  active: boolean
  href: string
  label: string
  icon: LucideIcon
  description: string
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      title={description}
      onClick={(e) => e.currentTarget.closest('details')?.removeAttribute('open')}
      className={`console-nav-link ${active ? 'is-active' : ''}`}
    >
      <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
      <span>{label}</span>
    </Link>
  )
}
function NavGroup({ group, activeHref }: { group: NavigationGroup; activeHref: string | null }) {
  return (
    <section className="console-nav-group">
      <h2>{group.label}</h2>
      <nav aria-label={group.label}>
        {group.items.map(({ href, label, icon, description }) => (
          <NavLink
            key={href}
            href={href}
            label={label}
            icon={icon}
            description={description}
            active={activeHref === href}
          />
        ))}
      </nav>
    </section>
  )
}
function SidebarContent() {
  const section = currentSection(usePathname())
  const activeHref = section.label === 'Workspace' || section.label === 'Profile' ? null : section.href
  const group = (scope: NavigationGroup['scope']) => navigationGroups.find((g) => g.scope === scope)!
  return (
    <div className="console-sidebar-content">
      <Link className="console-brand" href="/dashboard/home" aria-label="P11 Console home">
        <P11Logo />
        <span>
          <strong>Console</strong>
          <span className="console-brand-caption">Agency workspace</span>
        </span>
      </Link>
      <div className="console-sidebar-fixed">
        <NavGroup group={group('portfolio')} activeHref={activeHref} />
        <CommunitySwitcher />
      </div>
      <div className="console-sidebar-scroll">
        <nav aria-label="Community" className="console-nav-group">
          {group('community').items.map(({ href, label, icon, description }) => (
            <NavLink
              key={href}
              href={href}
              label={label}
              icon={icon}
              description={description}
              active={activeHref === href}
            />
          ))}
        </nav>
      </div>
      <div className="console-sidebar-footer">
        <NavGroup group={group('admin')} activeHref={activeHref} />
      </div>
    </div>
  )
}
export function Sidebar() {
  const drawer = useRef<HTMLDetailsElement>(null)
  // On narrow windows the drawer closes when the person clicks or taps anywhere outside it.
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      const element = drawer.current
      if (element?.open && !element.contains(event.target as Node)) element.removeAttribute('open')
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [])
  return (
    <aside className="console-sidebar">
      <div className="hidden h-dvh lg:block">
        <SidebarContent />
      </div>
      <details
        ref={drawer}
        className="console-mobile-navigation lg:hidden"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented) {
            e.currentTarget.removeAttribute('open')
            e.currentTarget.querySelector('summary')?.focus()
          }
        }}
      >
        <summary aria-label="Navigation">
          <Menu size={20} aria-hidden="true" />
          <span className="sr-only">Navigation</span>
        </summary>
        <div className="console-mobile-panel">
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <P11Logo className="p11-logo-mobile" />
            <button
              type="button"
              className="console-action"
              aria-label="Close navigation"
              onClick={() => {
                drawer.current?.removeAttribute('open')
                drawer.current?.querySelector('summary')?.focus()
              }}
            >
              <X size={16} /> Close
            </button>
          </div>
          <SidebarContent />
        </div>
      </details>
    </aside>
  )
}
