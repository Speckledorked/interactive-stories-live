// The living map: who holds what, where armies are, how goods move.
//
// Drawn from /api/campaigns/[id]/world-map, which has already left out
// whatever this viewer has not found. Colors are never the only way to tell
// two factions apart: territories carry their holder's name, borders are
// drawn between them, and everything is also there to read as a list.

'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Flag, Minus, Plus, Route, Scan, Swords } from 'lucide-react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { pusherClient } from '@/lib/pusher'
import { campaignChannel } from '@/lib/realtime/channels'
import { landAround, REACH } from '@/lib/game/worldMap/land'
import type { Spot } from '@/lib/game/worldMap/layout'
import type { MapArmy, MapPlace, WorldMapView } from '@/lib/game/worldMap/view'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { SectionHeader } from '@/components/ui/section-header'

/** One color each for the first eight factions, in the order they were
 *  founded. Any after that share a gray, and go by their name. */
const COLORS = 8
const colorOf = (slot: number) => `var(--map-${slot >= 0 && slot < COLORS ? slot + 1 : 'other'})`

const CONDITION: Record<MapPlace['condition'], string | null> = {
  ABANDONED: 'Abandoned', RUINED: 'In ruins', DAMAGED: 'Damaged', STABLE: null, PROSPEROUS: 'Thriving', CONTESTED: null,
}
const TRADE = { OPEN: 'Goods are moving', BLOCKADED: 'Cut off by the fighting', STORM: 'Held up by the weather' } as const
const STRENGTH = { thin: 'thin in numbers', ready: 'a fair force', strong: 'strong' } as const
const LAYERS = [
  { key: 'land', label: 'Territory', icon: Flag },
  { key: 'armies', label: 'Armies', icon: Swords },
  { key: 'trade', label: 'Trade', icon: Route },
] as const
type Layer = (typeof LAYERS)[number]['key']

interface Box { x: number; y: number; w: number; h: number }
const ZOOM = { in: 1.5, most: 5 }

export function WorldMap({ campaignId }: { campaignId: string }) {
  const [view, setView] = useState<WorldMapView | null>(null)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [shown, setShown] = useState<Record<Layer, boolean>>({ land: true, armies: true, trade: true })

  const load = useCallback(async () => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-map`)
      if (!response.ok) throw new Error('map')
      setView(await response.json())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [campaignId])

  // The world moves when a scene ends, and on its own while nobody plays.
  useEffect(() => {
    load()
    const onReturn = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onReturn)
    const timer = setInterval(onReturn, 60_000)
    const channel = pusherClient?.subscribe(campaignChannel(campaignId))
    channel?.bind('scene:resolved', load)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      clearInterval(timer)
      channel?.unbind('scene:resolved', load)
    }
  }, [campaignId, load])

  const place = view?.places.find((p) => p.id === selected) ?? null

  return (
    <section aria-label="World map" className="world-map">
      <SectionHeader title="The World" description="Who holds what, where armies are marching and how goods move." />
      {!view ? (
        <div className="mt-4 flex min-h-[240px] items-center justify-center rounded-lg border border-myth-border bg-myth-surface">
          {failed ? (
            <div className="text-center">
              <p className="mb-3 text-sm text-myth-ink-muted">The map could not be drawn.</p>
              <Button variant="secondary" size="sm" onClick={load}>Try again</Button>
            </div>
          ) : (
            <div role="status" aria-label="Drawing the map" className="h-8 w-8 animate-spin rounded-full border-b-2 border-myth-accent" />
          )}
        </div>
      ) : view.places.length === 0 ? (
        <p className="mt-4 rounded-lg border border-myth-border bg-myth-surface p-6 text-sm text-myth-ink-muted">
          Nowhere has been found yet. Places appear here as the story reaches them.
        </p>
      ) : (
        <>
          <div role="group" aria-label="What to show" className="mt-4 flex flex-wrap gap-2">
            {LAYERS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                aria-pressed={shown[key]}
                onClick={() => setShown((s) => ({ ...s, [key]: !s[key] }))}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3 text-sm transition-colors ${
                  shown[key]
                    ? 'border-myth-accent bg-myth-accent/10 text-myth-ink'
                    : 'border-myth-border text-myth-ink-muted hover:border-myth-border-strong'
                }`}
              >
                <Icon aria-hidden="true" className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <Chart view={view} shown={shown} selected={selected} onSelect={setSelected} />
            <div className="min-w-0" aria-live="polite">
              {place
                ? <PlaceCard campaignId={campaignId} view={view} place={place} onClose={() => setSelected(null)} />
                : <Powers view={view} />}
            </div>
          </div>
          <AsList view={view} onSelect={setSelected} />
        </>
      )}
    </section>
  )
}

function Chart({ view, shown, selected, onSelect }: {
  view: WorldMapView; shown: Record<Layer, boolean>; selected: string | null; onSelect: (id: string | null) => void
}) {
  const frame = useRef<SVGSVGElement>(null)
  const uid = useId().replace(/:/g, '')
  const [width, setWidth] = useState(800)
  const [camera, setCamera] = useState({ zoom: 1, x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)

  useEffect(() => {
    if (!frame.current) return
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 800))
    watch.observe(frame.current)
    return () => watch.disconnect()
  }, [])

  const at = useMemo(() => new Map(view.places.map((p) => [p.id, p])), [view])
  const slot = useMemo(() => new Map(view.factions.map((f, i) => [f.id, i])), [view])
  const land = useMemo(() => landAround(view.places), [view])

  const whole = useMemo<Box>(() => {
    const xs = view.places.map((p) => p.x)
    const ys = view.places.map((p) => p.y)
    const pad = REACH * 1.3
    const x = Math.min(...xs) - pad
    const y = Math.min(...ys) - pad
    const w = Math.max(...xs) + pad - x
    const h = Math.max(...ys) + pad - y
    // Never so narrow or so tall that it stops looking like a map.
    const wide = Math.max(w, h * 1.1, 520)
    const tall = Math.max(h, wide / 1.9)
    return { x: x - (wide - w) / 2, y: y - (tall - h) / 2, w: wide, h: tall }
  }, [view])

  const box: Box = {
    w: whole.w / camera.zoom, h: whole.h / camera.zoom,
    x: whole.x + whole.w / 2 + camera.x - whole.w / camera.zoom / 2,
    y: whole.y + whole.h / 2 + camera.y - whole.h / camera.zoom / 2,
  }
  /** Map units to a pixel, so words and marks stay one size at any zoom. */
  const px = box.w / width

  const look = (zoom: number, x: number, y: number) => {
    const z = Math.min(ZOOM.most, Math.max(1, zoom))
    const slackX = (whole.w - whole.w / z) / 2
    const slackY = (whole.h - whole.h / z) / 2
    setCamera({ zoom: z, x: Math.min(slackX, Math.max(-slackX, x)), y: Math.min(slackY, Math.max(-slackY, y)) })
  }

  const crowd = new Map<string, number>()
  const hosts = !shown.armies ? [] : view.armies.map((army) => {
    const from = at.get(army.at)!
    const to = army.next ? at.get(army.next)! : null
    const spot = to ? `${army.at}-${army.next}` : army.at
    const nth = crowd.get(spot) ?? 0
    crowd.set(spot, nth + 1)
    const along = Math.max(0.25, army.along)
    return to
      ? { army, to, x: from.x + (to.x - from.x) * along + nth * 20 * px, y: from.y + (to.y - from.y) * along }
      : { army, to, x: from.x + (18 + nth * 22) * px, y: from.y - 14 * px }
  })
  const names = placeNames(view, at, box, px, selected, shown.land, hosts)
  const fighting = new Set(hosts.filter((h) => h.army.doing === 'FIGHTING').map((h) => h.army.at))

  return (
    <div className="self-start overflow-hidden rounded-lg border border-myth-border bg-[var(--map-sea)]">
      <svg
        ref={frame}
        viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
        className="block w-full select-none"
        style={{ aspectRatio: `${whole.w} / ${whole.h}`, touchAction: camera.zoom > 1 ? 'none' : 'pan-y', cursor: camera.zoom > 1 ? 'grab' : 'default' }}
        role="group"
        aria-label={`Map of ${view.places.length} known places`}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, moved: false } }}
        onPointerMove={(e) => {
          const from = drag.current
          if (!from || camera.zoom === 1) return
          const dx = e.clientX - from.x
          const dy = e.clientY - from.y
          if (!from.moved && Math.hypot(dx, dy) < 5) return
          if (!from.moved) e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, moved: true }
          look(camera.zoom, camera.x - dx * px, camera.y - dy * px)
        }}
        onPointerUp={() => { setTimeout(() => { drag.current = null }, 0) }}
        onPointerCancel={() => { drag.current = null }}
        onClick={() => { if (!drag.current?.moved) onSelect(null) }}
      >
        <defs>
          <pattern id={`${uid}-dispute`} width={8 * px} height={8 * px} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width={3 * px} height={8 * px} fill="rgb(var(--myth-danger))" opacity={0.5} />
          </pattern>
        </defs>

        {view.places.map((p) => {
          const edges = land.get(p.id)!
          const d = `M${edges.map((e) => `${e.from.x} ${e.from.y}`).join('L')}Z`
          const color = p.holderId ? colorOf(slot.get(p.holderId) ?? -1) : null
          return (
            <g key={p.id}>
              <path d={d} fill="var(--map-land)" stroke="var(--map-land)" strokeWidth={px} />
              {shown.land && color && <path d={d} fill={color} opacity={0.34} />}
              {shown.land && p.contested && <path d={d} fill={`url(#${uid}-dispute)`} />}
            </g>
          )
        })}
        {view.places.map((p) => land.get(p.id)!.map((e, i) => {
          const across = e.across ? at.get(e.across) : null
          const border = across && across.holderId !== p.holderId
          if (across && !(shown.land && border)) return null
          return (
            <line
              key={`${p.id}-${i}`} x1={e.from.x} y1={e.from.y} x2={e.to.x} y2={e.to.y} strokeLinecap="round"
              stroke={border && p.holderId ? colorOf(slot.get(p.holderId) ?? -1) : 'var(--map-coast)'}
              strokeWidth={(across ? 1.75 : 1.25) * px}
            />
          )
        }))}

        {view.roads.map((r) => {
          const a = at.get(r.a)!
          const b = at.get(r.b)!
          return <line key={`${r.a}-${r.b}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="rgb(var(--myth-ink-faint))" strokeWidth={1.25 * px} strokeDasharray={`${3 * px} ${4 * px}`} opacity={0.55} />
        })}

        {shown.trade && view.trade.map((t) => (
          <polyline
            key={t.id} points={t.through.map((id) => `${at.get(id)!.x},${at.get(id)!.y}`).join(' ')} fill="none" strokeLinejoin="round" strokeLinecap="round"
            className={t.state === 'OPEN' ? 'world-map-trade' : undefined}
            stroke={t.state === 'OPEN' ? 'rgb(var(--myth-gold))' : t.state === 'BLOCKADED' ? 'rgb(var(--myth-danger))' : 'rgb(var(--myth-ink-muted))'}
            strokeWidth={3 * px} strokeDasharray={t.state === 'OPEN' ? `${9 * px} ${6 * px}` : `${1 * px} ${7 * px}`}
            style={{ ['--dash' as string]: `${-15 * px}` }}
          />
        ))}

        {view.places.map((p) => (
          <g
            key={p.id} role="button" tabIndex={0} aria-pressed={selected === p.id} aria-label={sayPlace(view, p)}
            className="world-map-place cursor-pointer outline-none"
            onClick={(e) => { e.stopPropagation(); if (!drag.current?.moved) onSelect(p.id) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p.id) } }}
          >
            <circle cx={p.x} cy={p.y} r={Math.min(22 * px, REACH * 0.7)} fill="transparent" />
            <circle className="world-map-ring" cx={p.x} cy={p.y} r={(5 + p.size * 1.5 + 4) * px} fill="none" stroke="rgb(var(--myth-accent))" strokeWidth={2 * px} opacity={selected === p.id ? 1 : 0} />
            <circle
              cx={p.x} cy={p.y} r={(3 + p.size * 1.5) * px} strokeWidth={2 * px}
              fill={p.condition === 'RUINED' || p.condition === 'ABANDONED' ? 'rgb(var(--myth-canvas))' : 'rgb(var(--myth-ink))'}
              stroke={p.condition === 'RUINED' || p.condition === 'ABANDONED' ? 'rgb(var(--myth-ink))' : 'rgb(var(--myth-canvas))'}
            />
            {p.here.length > 0 && (
              <path
                d={`M${p.x} ${p.y - (8 + p.size * 1.5) * px}l${-5 * px} ${-9 * px}h${10 * px}Z`}
                fill="rgb(var(--myth-gold))" stroke="rgb(var(--myth-canvas))" strokeWidth={1.5 * px}
              />
            )}
          </g>
        ))}

        <g pointerEvents="none">
          {names.map((n) => (
            <text
              key={n.key} x={n.x} y={n.y} textAnchor="middle" fontSize={n.size * px} fontWeight={n.big ? 600 : 500}
              letterSpacing={n.big ? 0.6 * px : 0} fontStyle={n.big ? 'italic' : 'normal'}
              fill="rgb(var(--myth-ink))" stroke="var(--map-halo)" strokeWidth={3 * px} paintOrder="stroke" strokeLinejoin="round"
            >
              {n.text}
            </text>
          ))}
        </g>

        {hosts.map(({ army, to, x, y }) => {
          const color = colorOf(slot.get(army.factionId) ?? -1)
          return (
            <g key={army.factionId} pointerEvents="none">
              {to && (
                <line x1={x} y1={y} x2={to.x} y2={to.y} stroke={color} strokeWidth={2.5 * px} strokeDasharray={`${2 * px} ${5 * px}`} strokeLinecap="round" />
              )}
              <Banner x={x} y={y} px={px} color={color} army={army} />
            </g>
          )
        })}
        {[...fighting].map((id) => {
          const p = at.get(id)!
          return <circle key={id} className="world-map-fight" cx={p.x} cy={p.y} r={16 * px} fill="none" stroke="rgb(var(--myth-danger))" strokeWidth={2 * px} pointerEvents="none" />
        })}
      </svg>

      <div className="flex justify-end gap-1 border-t border-myth-border bg-myth-surface p-1.5">
        <IconButton icon={Plus} label="Zoom in" variant="secondary" size="sm" onClick={() => {
          const p = selected && camera.zoom === 1 ? at.get(selected) : null
          look(camera.zoom * ZOOM.in, p ? p.x - whole.x - whole.w / 2 : camera.x, p ? p.y - whole.y - whole.h / 2 : camera.y)
        }} className="bg-myth-surface-raised" />
        <IconButton icon={Minus} label="Zoom out" variant="secondary" size="sm" onClick={() => look(camera.zoom / ZOOM.in, camera.x, camera.y)} className="bg-myth-surface-raised" />
        {camera.zoom > 1 && (
          <IconButton icon={Scan} label="Show the whole map" variant="secondary" size="sm" onClick={() => look(1, 0, 0)} className="bg-myth-surface-raised" />
        )}
      </div>
    </div>
  )
}

/** An army: a banner in its faction's color, with a notch for each step up in strength. */
function Banner({ x, y, px, color, army }: { x: number; y: number; px: number; color: string; army: MapArmy }) {
  const pips = { thin: 1, ready: 2, strong: 3 }[army.strength]
  return (
    <g transform={`translate(${x} ${y}) scale(${px})`} opacity={army.doing === 'HOME' ? 0.85 : 1}>
      <path d="M-8 -11h16v15l-8 6l-8 -6Z" fill={color} stroke="rgb(var(--myth-canvas))" strokeWidth={2} strokeLinejoin="round" />
      {Array.from({ length: pips }, (_, i) => (
        <rect key={i} x={-5} y={-7.5 + i * 4} width={10} height={2} fill="rgb(var(--myth-canvas))" />
      ))}
    </g>
  )
}

interface Name { key: string; text: string; x: number; y: number; size: number; big: boolean }

/** Names in order of how much they matter, leaving out any that would land on another. */
function placeNames(view: WorldMapView, at: Map<string, MapPlace>, box: Box, px: number, selected: string | null, land: boolean, hosts: Spot[]): Name[] {
  const taken: Box[] = []
  const names: Name[] = []
  const add = (name: Name, must = false) => {
    const w = name.text.length * name.size * (name.big ? 0.66 : 0.56) * px
    const h = name.size * 1.25 * px
    const spot = { x: name.x - w / 2, y: name.y - h * 0.8, w, h }
    if (!must) {
      if (spot.x < box.x || spot.x + w > box.x + box.w || spot.y < box.y || spot.y + h > box.y + box.h) return
      if (taken.some((t) => spot.x < t.x + t.w && t.x < spot.x + spot.w && spot.y < t.y + t.h && t.y < spot.y + spot.h)) return
    }
    taken.push(spot)
    names.push(name)
  }
  for (const p of view.places) taken.push({ x: p.x - 8 * px, y: p.y - 8 * px, w: 16 * px, h: 16 * px })
  for (const h of hosts) taken.push({ x: h.x - 9 * px, y: h.y - 12 * px, w: 18 * px, h: 24 * px })
  const under = (p: MapPlace): Name => ({ key: p.id, text: p.name, x: p.x, y: p.y + (19 + p.size * 1.5) * px, size: 12, big: false })

  const chosen = selected ? at.get(selected) : null
  if (chosen) add(under(chosen), true)
  if (land) {
    for (const f of view.factions) {
      const held = view.places.filter((p) => p.holderId === f.id)
      if (held.length === 0) continue
      const mid = { x: held.reduce((t, p) => t + p.x, 0) / held.length, y: held.reduce((t, p) => t + p.y, 0) / held.length }
      const heart = [...held].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]
      const before = names.length
      for (const up of [-22, -36, 40]) {
        if (names.length > before) break
        add({ key: f.id, text: f.name, x: heart.x, y: heart.y + up * px, size: 14, big: true })
      }
    }
  }
  const matters = (p: MapPlace) => (p.here.length > 0 ? 100 : 0) + (p.contested ? 50 : 0) + p.size
  for (const p of [...view.places].sort((a, b) => matters(b) - matters(a))) if (p !== chosen) add(under(p))
  return names
}

const nameIn = (view: WorldMapView, id: string | null) => view.factions.find((f) => f.id === id)?.name ?? null
const placeIn = (view: WorldMapView, id: string | null) => view.places.find((p) => p.id === id)?.name ?? null

function sayPlace(view: WorldMapView, p: MapPlace): string {
  const holder = nameIn(view, p.holderId)
  return [p.name, holder ? `held by ${holder}` : 'held by nobody you know of', p.contested && 'being fought over', p.here.length > 0 && `${list(p.here)} here`].filter(Boolean).join(', ')
}

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

function sayArmy(view: WorldMapView, army: MapArmy): string {
  const at = placeIn(view, army.at)
  const next = placeIn(view, army.next)
  const bound = placeIn(view, army.bound)
  const against = army.against.length > 0 ? ` against ${list(army.against)}` : ''
  if (army.doing === 'HOME') return `At home in ${at}`
  if (army.doing === 'FIGHTING') return `Fighting at ${at}${against}`
  const road = next ? `On the road from ${at} to ${next}` : `At ${at}`
  if (army.doing === 'RETURNING') return `${road}, going home`
  return `${road}${bound && bound !== next ? `, bound for ${bound}` : ''}${against}`
}

function Swatch({ view, id }: { view: WorldMapView; id: string }) {
  return <span aria-hidden="true" className="mt-1 h-3 w-3 flex-shrink-0 rounded-sm" style={{ background: colorOf(view.factions.findIndex((f) => f.id === id)) }} />
}

/** With nothing picked: every faction on the map, which is also the key to its colors. */
function Powers({ view }: { view: WorldMapView }) {
  const powers = view.factions
    .map((f) => ({ ...f, holds: view.places.filter((p) => p.holderId === f.id).length, army: view.armies.find((a) => a.factionId === f.id) }))
    .filter((f) => f.holds > 0 || f.army)
    .sort((a, b) => b.holds - a.holds)
  return (
    <div className="rounded-lg border border-myth-border bg-myth-surface p-4">
      <h3 className="text-sm font-semibold text-myth-ink">Powers</h3>
      {powers.length === 0 && <p className="mt-2 text-sm text-myth-ink-muted">Nobody you know of holds any of this land.</p>}
      <ul className="mt-3 space-y-3">
        {powers.map((f) => (
          <li key={f.id} className="flex gap-2.5">
            <Swatch view={view} id={f.id} />
            <div className="min-w-0 text-sm">
              <p className="font-medium text-myth-ink">{f.name}</p>
              <p className="text-myth-ink-muted">{f.holds === 0 ? 'Holds no land you know of' : f.holds === 1 ? 'Holds one place' : `Holds ${f.holds} places`}</p>
              {f.army && <p className="text-myth-ink-muted">Its army is {STRENGTH[f.army.strength]}. {sayArmy(view, f.army)}.</p>}
            </div>
          </li>
        ))}
      </ul>
      {view.wars.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-semibold text-myth-ink">Wars</h3>
          <ul className="mt-2 space-y-2 text-sm">
            {view.wars.map((w) => (
              <li key={w.id}>
                <p className="font-medium text-myth-ink">{w.name}</p>
                <p className="text-myth-ink-muted">
                  {nameIn(view, w.attackerId)} against {nameIn(view, w.defenderId)}{w.placeId ? ` over ${placeIn(view, w.placeId)}` : ''}. It {w.standing === 'evenly matched' ? 'is evenly matched' : w.standing}.
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      <dl className="mt-5 grid grid-cols-[2.25rem_1fr] items-center gap-y-2 border-t border-myth-border pt-4 text-xs text-myth-ink-muted">
        <Key says="Trade moving"><line x1="2" y1="8" x2="30" y2="8" stroke="rgb(var(--myth-gold))" strokeWidth="3" strokeDasharray="8 5" strokeLinecap="round" /></Key>
        <Key says="Trade cut off"><line x1="2" y1="8" x2="30" y2="8" stroke="rgb(var(--myth-danger))" strokeWidth="3" strokeDasharray="1 7" strokeLinecap="round" /></Key>
        <Key says="Land being fought over"><path d="M4 14L12 2M12 14L20 2M20 14L28 2" stroke="rgb(var(--myth-danger))" strokeWidth="3" opacity="0.6" /></Key>
        <Key says="An army, with more bars the stronger it is"><g transform="translate(16 8.5) scale(0.75)"><path d="M-8 -11h16v15l-8 6l-8 -6Z" fill="rgb(var(--myth-ink-muted))" /><rect x="-5" y="-7.5" width="10" height="2" fill="rgb(var(--myth-canvas))" /><rect x="-5" y="-3.5" width="10" height="2" fill="rgb(var(--myth-canvas))" /></g></Key>
        <Key says="Where characters are"><path d="M16 13l-5 -9h10Z" fill="rgb(var(--myth-gold))" /></Key>
      </dl>
    </div>
  )
}

function Key({ says, children }: { says: string; children: React.ReactNode }) {
  return (
    <>
      <dt><svg aria-hidden="true" width="32" height="16" viewBox="0 0 32 16">{children}</svg></dt>
      <dd>{says}</dd>
    </>
  )
}

function PlaceCard({ campaignId, view, place, onClose }: { campaignId: string; view: WorldMapView; place: MapPlace; onClose: () => void }) {
  const holder = nameIn(view, place.holderId)
  const war = view.wars.find((w) => w.placeId === place.id)
  const armies = view.armies.filter((a) => a.at === place.id || a.next === place.id || a.bound === place.id)
  const trade = view.trade.filter((t) => t.through[0] === place.id || t.through[t.through.length - 1] === place.id)
  const roads = view.roads.flatMap((r) => (r.a === place.id ? [r.b] : r.b === place.id ? [r.a] : []))
  const facts = [CONDITION[place.condition], place.stormy && 'Under a severe storm'].filter(Boolean)
  return (
    <div className="rounded-lg border border-myth-border bg-myth-surface p-4 text-sm">
      <h3 className="font-display text-lg font-semibold text-myth-ink">{place.name}</h3>
      {place.type && <p className="text-myth-ink-faint first-letter:uppercase">{place.type}</p>}
      <p className="mt-3 flex gap-2.5 text-myth-ink">
        {place.holderId && <Swatch view={view} id={place.holderId} />}
        <span>{holder ? `Held by ${holder}` : 'Held by nobody you know of'}</span>
      </p>
      {place.contested && (
        <p className="mt-1 text-myth-danger">
          {war ? `Being fought over in ${war.name}` : 'Its hold on this place is disputed'}
        </p>
      )}
      {facts.map((f) => <p key={f as string} className="mt-1 text-myth-ink-muted">{f}</p>)}
      {place.here.length > 0 && <p className="mt-1 text-myth-gold">{list(place.here)} {place.here.length === 1 ? 'is' : 'are'} here</p>}
      {armies.length > 0 && (
        <Part title="Armies">
          {armies.map((a) => <li key={a.factionId}><span className="text-myth-ink">{nameIn(view, a.factionId)}.</span> {sayArmy(view, a)}.</li>)}
        </Part>
      )}
      {trade.length > 0 && (
        <Part title="Trade">
          {trade.map((t) => (
            <li key={t.id}><span className="text-myth-ink">With {placeIn(view, t.through[0] === place.id ? t.through[t.through.length - 1] : t.through[0])}.</span> {TRADE[t.state]}.</li>
          ))}
        </Part>
      )}
      {roads.length > 0 && <Part title="Roads to"><li>{list(roads.flatMap((id) => placeIn(view, id) ?? []))}</li></Part>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <Link
          href={`/campaigns/${campaignId}/world?type=LOCATION&entry=${encodeURIComponent(place.name)}`}
          className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-myth-accent hover:text-myth-accent-hover"
        >
          What is known of it <ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link>
        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>
    </div>
  )
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <h4 className="font-medium text-myth-ink">{title}</h4>
      <ul className="mt-1 space-y-1 text-myth-ink-muted">{children}</ul>
    </div>
  )
}

function AsList({ view, onSelect }: { view: WorldMapView; onSelect: (id: string) => void }) {
  return (
    <details className="mt-4 rounded-lg border border-myth-border bg-myth-surface">
      <summary className="flex min-h-[44px] cursor-pointer items-center px-4 text-sm font-medium text-myth-ink">Read it as a list</summary>
      <ul className="divide-y divide-myth-border border-t border-myth-border">
        {[...view.places].sort((a, b) => a.name.localeCompare(b.name)).map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onSelect(p.id)} className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-x-4 px-4 py-2 text-left text-sm hover:bg-myth-surface-raised">
              <span className="font-medium text-myth-ink">{p.name}</span>
              <span className="text-myth-ink-muted">{nameIn(view, p.holderId) ?? 'Nobody you know of'}{p.contested ? ', being fought over' : ''}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
