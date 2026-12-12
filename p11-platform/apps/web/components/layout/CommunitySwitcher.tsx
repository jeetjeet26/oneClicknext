'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronsUpDown, Search } from 'lucide-react'
import { usePropertyContext } from './PropertyContext'

const RECENT_KEY = 'p11_recent_property_ids'
const RECENT_LIMIT = 4

function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** Searchable community picker. Sets the community every Community page follows. */
export function CommunitySwitcher() {
  const { properties, currentProperty, setProperty, loading, loadError, isSwitchingProperty } =
    usePropertyContext()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [recent, setRecent] = useState<string[]>([])
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const listId = useId()

  // Remember the communities this person opens most recently on this browser.
  useEffect(() => {
    if (!currentProperty.id) return
    const next = [currentProperty.id, ...readRecent().filter((id) => id !== currentProperty.id)].slice(
      0,
      RECENT_LIMIT + 1,
    )
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(next))
    } catch {
      /* Recents are a convenience only. */
    }
  }, [currentProperty.id])

  useEffect(() => {
    if (!open) return
    input.current?.focus()
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  const options = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (term) {
      return properties
        .filter((property) => `${property.name} ${property.city ?? ''}`.toLowerCase().includes(term))
        .map((property) => ({ property, recent: false }))
    }
    const recents = recent
      .filter((id) => id !== currentProperty.id)
      .map((id) => properties.find((property) => property.id === id))
      .filter((property): property is (typeof properties)[number] => !!property)
      .slice(0, RECENT_LIMIT)
    const recentIds = new Set(recents.map((property) => property.id))
    return [
      ...recents.map((property) => ({ property, recent: true })),
      ...properties
        .filter((property) => !recentIds.has(property.id))
        .map((property) => ({ property, recent: false })),
    ]
  }, [properties, query, recent, currentProperty.id])

  useEffect(() => {
    if (open && options[active])
      document.getElementById(listId + '-' + options[active].property.id)?.scrollIntoView({ block: 'nearest' })
  }, [open, options, active, listId])
  function close(restoreFocus = true) {
    setOpen(false)
    setQuery('')
    setActive(0)
    if (restoreFocus) trigger.current?.focus()
  }
  function choose(id: string) {
    setProperty(id)
    close()
    const drawer = root.current?.closest('details')
    if (drawer?.open) {
      drawer.open = false
      drawer.querySelector('summary')?.focus()
    }
  }

  const disabled = loading || isSwitchingProperty || properties.length === 0
  const label = loading
    ? 'Loading communities…'
    : properties.length === 0
      ? loadError
        ? 'Communities unavailable'
        : 'No communities yet'
      : currentProperty.name
  const firstOther = options.findIndex((option) => !option.recent)
  const showGroups = !query.trim() && firstOther > 0

  return (
    <div ref={root} className="console-switcher">
      <button
        ref={trigger}
        type="button"
        className="console-switcher-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Community: ${label}. Change community`}
        disabled={disabled}
        onClick={() => {
          setRecent(readRecent())
          setOpen((value) => !value)
        }}
      >
        <span className="min-w-0">
          <span className="console-switcher-caption">Community</span>
          <span className="console-switcher-name">{label}</span>
        </span>
        <ChevronsUpDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div
          className="console-switcher-panel"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              close()
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setActive((value) => Math.min(value + 1, options.length - 1))
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActive((value) => Math.max(value - 1, 0))
            }
            if (event.key === 'Enter' && options[active]) {
              event.preventDefault()
              choose(options[active].property.id)
            }
          }}
        >
          <label className="console-switcher-search">
            <Search size={15} aria-hidden="true" />
            <input
              ref={input}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={options[active] ? `${listId}-${options[active].property.id}` : undefined}
              aria-label="Search communities"
              placeholder={`Search ${properties.length} communities`}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(0)
              }}
            />
          </label>
          <ul id={listId} role="listbox" aria-label="Communities" className="console-switcher-list">
            {options.length === 0 && (
              <li className="console-switcher-empty">No community matches “{query.trim()}”.</li>
            )}
            {options.map(({ property, recent: isRecent }, index) => (
              <li key={property.id} role="presentation">
                {showGroups && index === 0 && <p className="console-switcher-group">Recent</p>}
                {showGroups && index === firstOther && <p className="console-switcher-group">All communities</p>}
                <button
                  type="button"
                  role="option"
                  id={`${listId}-${property.id}`}
                  aria-selected={property.id === currentProperty.id}
                  data-active={index === active || undefined}
                  data-recent={isRecent || undefined}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(property.id)}
                >
                  <span className="min-w-0 truncate">{property.name}</span>
                  {property.city && <span className="console-switcher-city">{property.city}</span>}
                  {property.id === currentProperty.id && <Check size={14} aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * A standard select kept in the header for assistive technology and automated tests.
 * It is visually hidden; sighted users use the searchable switcher in the sidebar.
 */
export function CommunitySelectFallback() {
  const { properties, currentProperty, setProperty, loading, isSwitchingProperty } = usePropertyContext()
  return (
    <label className="sr-only">
      Community
      <select
        aria-label="Property"
        tabIndex={-1}
        value={currentProperty.id}
        onChange={(event) => setProperty(event.target.value)}
        disabled={loading || isSwitchingProperty || properties.length === 0}
      >
        {properties.length === 0 && <option value="">No communities yet</option>}
        {properties.map((property) => (
          <option key={property.id} value={property.id}>
            {property.name}
            {property.city ? ` • ${property.city}` : ''}
          </option>
        ))}
      </select>
    </label>
  )
}
