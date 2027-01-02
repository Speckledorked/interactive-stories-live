// The living map: the lie of the land, who holds what, where armies are, how
// goods move. Laid out like a wiki's own maps: search it, narrow it to one
// sort of place, choose a place to read about it.
//
// Drawn from /api/campaigns/[id]/world-map, which has already left out
// whatever this viewer has not found. Colors are never the only way to tell
// two factions apart: territories carry their holder's name, borders are
// drawn between them, and everything is also there to read as a list.

'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Flag, Minus, Mountain, Plus, Route, Scan, Search, Swords } from 'lucide-react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { pusherClient } from '@/lib/pusher'
import { campaignChannel } from '@/lib/realtime/channels'
import { PLACE_KINDS, placeKind, type PlaceKind } from '@/lib/game/worldMap/kinds'
import { groundBetween, landAround, REACH } from '@/lib/game/worldMap/land'
import type { Spot } from '@/lib/game/worldMap/layout'
import type { MapArmy, MapPlace, WorldMapView } from '@/lib/game/worldMap/view'
import { NameWorld } from './NameWorld'
import { MoveBar, PictureTools } from './PictureTools'
import { Compass, line, outline, PlaceArt, road, scenery, Scenery, wander } from './mapArt'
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
const KNOWN: Record<MapPlace['known'], string | null> = {
  NOW: null, VISITED: 'As it was when you last had word of it.', TOLD: 'Going by what you have heard.', NAMED: 'You know there is such a place, and little more.',
}
const TRADE = { OPEN: 'Goods are moving', BLOCKADED: 'Nothing is getting through', STORM: 'Held up by the weather' } as const
const STRENGTH = { thin: 'thin in numbers', ready: 'a fair force', strong: 'strong' } as const
const LAYERS = [
  { key: 'land', label: 'Territory', icon: Flag },
  { key: 'ground', label: 'Terrain', icon: Mountain },
  { key: 'armies', label: 'Armies', icon: Swords },
  { key: 'trade', label: 'Trade', icon: Route },
] as const
type Layer = (typeof LAYERS)[number]['key']

interface Box { x: number; y: number; w: number; h: number }
const ZOOM = { in: 1.5, most: 5 }

export function WorldMap({ campaignId }: { campaignId: string }) {
  const [whole, setView] = useState<WorldMapView | null>(null)
  // Undefined until they choose: then it is wherever their character is.
  const [chosen, setWorld] = useState<string | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [everything, setEverything] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [shown, setShown] = useState<Record<Layer, boolean>>({ land: true, ground: true, armies: true, trade: true })
  const [kind, setKind] = useState<PlaceKind | null>(null)
  const [redraw, setRedraw] = useState<{ busy: boolean; says: string | null; failed?: boolean }>({ busy: false, says: null })

  const [moving, setMoving] = useState<{ id: string; to: Spot } | null>(null)

  const worlds = whole ? worldsIn(whole) : []
  const world = chosen !== undefined && worlds.includes(chosen) ? chosen : whole?.places.find((p) => p.known === 'NOW' && !whole.lifted)?.world ?? worlds[0] ?? null
  const view = useMemo(() => whole && onWorld(whole, world), [whole, world])

  const query = everything ? '?everything=1' : ''
  const url = `/api/campaigns/${campaignId}/world-map${query}`
  const load = useCallback(async () => {
    try {
      const response = await authenticatedFetch(url)
      if (!response.ok) throw new Error('map')
      setView(await response.json())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [url])

  // The world moves when a scene ends, and on its own while nobody plays.
  useEffect(() => {
    load()
    const onReturn = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onReturn)
    const timer = setInterval(onReturn, 60_000)
    const channel = pusherClient?.subscribe(campaignChannel(campaignId))
    channel?.bind('scene:resolved', load)
    channel?.bind('world:turned', load)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      clearInterval(timer)
      channel?.unbind('scene:resolved', load)
      channel?.unbind('world:turned', load)
    }
  }, [campaignId, load])

  const backdrop = usePicture(`/api/campaigns/${campaignId}/world-map/picture${query}`, view?.picture?.key ?? null)

  const redrawMap = async () => {
    setRedraw({ busy: true, says: null })
    try {
      const response = await authenticatedFetch(url, { method: 'POST' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error)
      setView(body.map)
      setSelected(null)
      setRedraw({ busy: false, says: body.added.length > 0 ? `Redrawn, with ${list(body.added)} added.` : 'Redrawn.' })
    } catch (error) {
      setRedraw({ busy: false, failed: true, says: error instanceof Error && error.message ? error.message : 'The map could not be redrawn just now.' })
    }
  }

  const place = view?.places.find((p) => p.id === selected) ?? null
  const peek = view?.places.find((p) => p.id === hovered) ?? null
  const kinds = PLACE_KINDS.filter((k) => view?.places.some((p) => placeKind(p.type, p.name) === k.key))

  return (
    <section aria-label="World map" className="world-map">
      <SectionHeader title="The World" description="The world as your character knows it: who holds what, where armies are marching and how goods move." />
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
          Your character knows of nowhere yet. Places appear here as they go to them or hear of them.
        </p>
      ) : (
        <>
          {worlds.length > 1 && (
            <div role="group" aria-label="Which world" className="mt-4 flex flex-wrap items-center gap-2">
              {worlds.map((w) => (
                <button
                  key={w ?? ''} type="button" aria-pressed={w === world}
                  onClick={() => { setSelected(null); setMoving(null); setKind(null); setWorld(w) }}
                  className={`min-h-[44px] rounded-lg border px-4 text-sm font-medium transition-colors ${
                    w === world ? 'border-myth-accent bg-myth-accent/10 text-myth-ink' : 'border-myth-border text-myth-ink-muted hover:border-myth-border-strong'
                  }`}
                >
                  {w ?? whole?.worldName ?? 'The world of this story'}
                </button>
              ))}
              {whole?.mayRedraw && world === null && <NameWorld url={url} name={whole.worldName} onNamed={setView} />}
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Finder view={view} onFind={(id) => { setKind(null); setSelected(id) }} />
            {kinds.length > 1 && (
              <label className="flex min-h-[44px] items-center">
                <span className="sr-only">Sort of place</span>
                <select
                  value={kind ?? ''} onChange={(e) => setKind((e.target.value || null) as PlaceKind | null)}
                  className="min-h-[44px] rounded-lg border border-myth-border bg-myth-surface px-3 text-sm text-myth-ink"
                >
                  <option value="">Every sort of place</option>
                  {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                </select>
              </label>
            )}
          </div>
          <div role="group" aria-label="What to show" className="mt-2 flex flex-wrap gap-2">
            {LAYERS.filter((l) => (l.key === 'ground' ? !view.picture : !world)).map(({ key, label, icon: Icon }) => (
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
            <Chart
              key={world ?? ''} view={view} shown={shown} kind={kind} selected={selected} onSelect={setSelected} backdrop={backdrop}
              moving={moving} onMove={(to) => setMoving((m) => m && { ...m, to })}
              onHover={setHovered}
            />
            <div className="min-w-0" aria-live="polite">
              {moving && place
                ? (
                  <MoveBar
                    campaignId={campaignId} name={place.name} placeId={moving.id} to={moving.to} query={query}
                    onStep={(dx, dy) => setMoving((m) => m && { ...m, to: { x: m.to.x + dx, y: m.to.y + dy } })}
                    onDone={(next) => { if (next) setView(next); setMoving(null) }}
                  />
                )
                : place
                ? (
                  <PlaceCard
                    campaignId={campaignId} view={view} place={place} onClose={() => setSelected(null)}
                    onMove={view.picture && view.mayRedraw ? () => setMoving({ id: place.id, to: { x: place.x, y: place.y } }) : undefined}
                  />
                )
                : peek
                ? <PlacePeek view={view} place={peek} />
                : <Powers view={view} />}
            </div>
          </div>
          <AsList view={view} onSelect={setSelected} />
          {view.mayLift && (
            <label className="mt-4 flex min-h-[44px] items-center gap-3 text-sm text-myth-ink-muted">
              <input type="checkbox" checked={everything} onChange={(e) => { setSelected(null); setMoving(null); setEverything(e.target.checked) }} className="h-5 w-5 accent-myth-accent" />
              Show the whole world as it really is, including what your character does not know
            </label>
          )}
          {view.mayRedraw && !world && <PictureTools campaignId={campaignId} view={view} query={query} onChange={(next) => { setSelected(null); setMoving(null); setView(next) }} />}
          {view.mayRedraw && !world && !view.picture && (
            <div className="mt-4 rounded-lg border border-myth-border bg-myth-surface p-4 text-sm">
              <p className="text-myth-ink">{view.charted ? 'Something in the wrong place?' : 'This map was laid out from the roads alone.'}</p>
              <p className="mt-1 text-myth-ink-muted">
                Redraw it to put everything where the lore and the world&apos;s own geography say it is. Places move, roads change to match,
                and important places from imported lore are added. Who holds what stays as it is.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button variant="secondary" size="sm" disabled={redraw.busy} onClick={redrawMap}>{redraw.busy ? 'Redrawing…' : 'Redraw the map'}</Button>
                <span role="status" className={redraw.failed ? 'text-myth-danger' : 'text-myth-ink-muted'}>{redraw.says}</span>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}

/** The worlds they know anything of, the story's own first. */
function worldsIn(view: WorldMapView): Array<string | null> {
  return [...new Set(view.places.map((p) => p.world))].sort((a, b) => (a ?? '').localeCompare(b ?? ''))
}

/** The part of what they know that is on one world. Powers, wars and seas are all the story's own. */
function onWorld(view: WorldMapView, world: string | null): WorldMapView {
  const places = view.places.filter((p) => p.world === world)
  if (places.length === view.places.length) return view
  const there = new Set(places.map((p) => p.id))
  return {
    ...view, places,
    roads: view.roads.filter((r) => there.has(r.a) && there.has(r.b)),
    trade: view.trade.filter((t) => t.through.every((id) => there.has(id))),
    armies: view.armies.filter((a) => there.has(a.at)),
    battles: view.battles.filter((b) => there.has(b.placeId)),
    ...(world ? { picture: null, seas: [], wars: [], factions: [] } : {}),
  }
}

/** The map picture as this viewer may see it, asked for again only when that changes. */
function usePicture(url: string, key: string | null): string | null {
  const [src, setSrc] = useState<string | null>(null)
  const held = useRef<string | null>(null)
  // The one on show is let go only once there is another to put in its place.
  const show = useCallback((next: string | null) => {
    if (held.current) URL.revokeObjectURL(held.current)
    held.current = next
    setSrc(next)
  }, [])
  useEffect(() => () => { if (held.current) URL.revokeObjectURL(held.current) }, [])
  useEffect(() => {
    if (!key) { show(null); return }
    let gone = false
    authenticatedFetch(url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('picture'))))
      .then((b) => { if (!gone) show(URL.createObjectURL(b)) })
      .catch(() => { if (!gone) show(null) })
    return () => { gone = true }
  }, [url, key, show])
  return src
}

/** Type a name, get taken to it. */
function Finder({ view, onFind }: { view: WorldMapView; onFind: (id: string) => void }) {
  const [text, setText] = useState('')
  const sought = text.trim().toLowerCase()
  const found = !sought ? [] : view.places
    .filter((p) => [p.name, p.region, p.landmass].some((n) => n?.toLowerCase().includes(sought)))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(sought)) - Number(a.name.toLowerCase().startsWith(sought)) || a.name.localeCompare(b.name))
    .slice(0, 6)
  const go = (id: string) => { onFind(id); setText('') }
  return (
    <form
      role="search" className="relative w-full sm:w-72"
      onSubmit={(e) => { e.preventDefault(); if (found[0]) go(found[0].id) }}
      onKeyDown={(e) => { if (e.key === 'Escape') setText('') }}
    >
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-myth-ink-faint" />
      <input
        type="search" value={text} onChange={(e) => setText(e.target.value)} aria-label="Find a place" placeholder="Find a place or region"
        className="min-h-[44px] w-full rounded-lg border border-myth-border bg-myth-surface pl-9 pr-3 text-sm text-myth-ink placeholder:text-myth-ink-faint"
      />
      {sought && (
        <ul className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-myth-border-strong bg-myth-surface-raised shadow-lg">
          {found.length === 0 && <li className="px-3 py-3 text-sm text-myth-ink-muted">Nowhere you have found goes by that.</li>}
          {found.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => go(p.id)} className="flex min-h-[44px] w-full items-center justify-between gap-3 px-3 text-left text-sm text-myth-ink hover:bg-myth-accent/10">
                <span>{p.name}</span><span className="truncate text-xs text-myth-ink-faint">{p.region ?? p.landmass}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  )
}

function Chart({ view, shown, kind, selected, onSelect, backdrop, moving, onMove, onHover }: {
  view: WorldMapView; shown: Record<Layer, boolean>; kind: PlaceKind | null; selected: string | null; onSelect: (id: string | null) => void
  backdrop: string | null; moving: { id: string; to: Spot } | null; onMove: (to: Spot) => void
  onHover: (id: string | null) => void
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
  const ground = useMemo(() => groundBetween(view.places, view.seas), [view])
  /** Every piece of land, with the place it goes with. */
  const pieces = useMemo(() => {
    const spots = [...view.places.map((p) => ({ id: p.id, x: p.x, y: p.y, of: p.id })), ...ground]
    const land = landAround(spots)
    return spots.map((s) => ({ ...s, place: at.get(s.of)!, edges: land.get(s.id)! }))
  }, [view, ground, at])
  const art = useMemo(() => {
    const placeOf = new Map(pieces.map((p) => [p.id, p.place]))
    const shapes = pieces.map((p) => ({ id: p.id, place: p.place, d: outline(p.edges) }))
    const coast = pieces.flatMap((p) => p.edges.filter((e) => !e.across).map((e) => line(wander(e)))).join('')
    /** Each faction's land and the line around it. */
    const realms = view.factions.flatMap((f) => {
      const own = pieces.filter((p) => p.place.holderId === f.id)
      if (own.length === 0) return []
      const rim = own.flatMap((p) => p.edges.filter((e) => !e.across || placeOf.get(e.across)!.holderId !== f.id))
      return [{
        id: f.id, land: own.map((p) => shapes.find((s) => s.id === p.id)!.d).join(''),
        rim: rim.map((e) => line(wander(e))).join(''),
        borders: rim.filter((e) => e.across).map((e) => line(wander(e))).join(''),
      }]
    })
    const clear = [...view.places, ...view.roads.flatMap((r) => road(at.get(r.a)!, at.get(r.b)!).filter((_, n) => n % 3 === 0))]
    const drawn = pieces
      // The ground changes a little way out from the place that is known for it.
      .filter((p) => Math.hypot(p.x - p.place.x, p.y - p.place.y) < REACH * 2.5)
      .flatMap((p) => scenery(p, p.id === p.of, p.place.terrain, clear))
    return { shapes, coast, realms, drawn }
  }, [pieces, view, at])

  const whole = useMemo<Box>(() => {
    if (view.picture) return { x: 0, y: 0, w: view.picture.w, h: view.picture.h }
    const xs = view.places.map((p) => p.x)
    const ys = view.places.map((p) => p.y)
    const pad = REACH * 1.7
    const x = Math.min(...xs) - pad
    const y = Math.min(...ys) - pad
    const w = Math.max(...xs) + pad - x
    const h = Math.max(...ys) + pad - y
    // Never so narrow or so tall that it stops looking like a map.
    const wide = Math.max(w, h * 1.1, 520)
    const tall = Math.max(h, wide / 1.9)
    return { x: x - (wide - w) / 2, y: y - (tall - h) / 2, w: wide, h: tall }
  }, [view])

  /** The emptiest corner, if any of them has room for the rose. */
  const rose = useMemo(() => {
    const [dx, dy] = [62, 66]
    const corners = [whole.x + dx, whole.x + whole.w - dx].flatMap((x) => [whole.y + dy + 12, whole.y + whole.h - dy].map((y) => ({ x, y })))
    const room = (c: Spot) => Math.min(...pieces.map((p) => Math.hypot(p.x - c.x, p.y - c.y)), ...view.seas.map((p) => Math.hypot(p.x - c.x, p.y - c.y)))
    const best = corners.reduce((a, b) => (room(b) > room(a) ? b : a))
    return view.charted && !view.picture && room(best) > 140 ? best : null
  }, [whole, pieces, view])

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
    if (!to) return { army, ahead: null, x: from.x + (24 + nth * 22) * px, y: from.y - 16 * px }
    const ahead = road(from, to, along, 1)
    return { army, ahead, x: ahead[0].x + nth * 20 * px, y: ahead[0].y }
  })
  const fits = (p: MapPlace) => !kind || p.id === selected || placeKind(p.type, p.name) === kind
  const names = placeNames(view, at, box, px, selected, shown, hosts, fits)

  // Somewhere picked from the search or the list may be off the edge of a zoomed map.
  useEffect(() => {
    const p = selected ? at.get(selected) : null
    if (!p || camera.zoom === 1) return
    if (p.x < box.x || p.x > box.x + box.w || p.y < box.y || p.y > box.y + box.h) look(camera.zoom, p.x - whole.x - whole.w / 2, p.y - whole.y - whole.h / 2)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the choice changes, or it would fight the drag
  }, [selected])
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
        onClick={(e) => {
          if (drag.current?.moved) return
          if (!moving) { onSelect(null); return }
          const on = e.currentTarget.getBoundingClientRect()
          onMove({ x: Math.round(box.x + ((e.clientX - on.left) / on.width) * box.w), y: Math.round(box.y + ((e.clientY - on.top) / on.height) * box.h) })
        }}
      >
        <defs>
          <pattern id={`${uid}-dispute`} width={7} height={7} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width={1.6} height={7} fill="var(--map-blood)" opacity={0.55} />
          </pattern>
          <radialGradient id={`${uid}-age`} cx="50%" cy="48%" r="72%">
            <stop offset="55%" stopColor="var(--map-age)" stopOpacity={0} />
            <stop offset="100%" stopColor="var(--map-age)" stopOpacity={0.5} />
          </radialGradient>
          {art.realms.map((r) => <clipPath key={r.id} id={`${uid}-${r.id}`}><path d={r.land} /></clipPath>)}
        </defs>

        {backdrop && <image href={backdrop} x={0} y={0} width={whole.w} height={whole.h} preserveAspectRatio="none" />}
        {!view.picture && <>
        {/* Ripples along the coast: wide lines with the sea painted back over all but their edges. */}
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {[[44, 0.28], [28, 0.42], [14, 0.6]].map(([wide, dark]) => (
            <g key={wide}>
              <path d={art.coast} stroke="var(--map-sea)" strokeWidth={wide + 1.8} />
              <path d={art.coast} stroke="var(--map-water-ink)" strokeWidth={wide + 1.8} opacity={dark} />
              <path d={art.coast} stroke="var(--map-sea)" strokeWidth={wide} />
            </g>
          ))}
        </g>
        {art.shapes.map(({ id, d }) => <path key={id} d={d} fill="var(--map-land)" stroke="var(--map-land)" strokeWidth={1.5} />)}
        </>}
        {shown.land && art.realms.map((r) => {
          const color = colorOf(slot.get(r.id) ?? -1)
          return (
            <g key={r.id} clipPath={`url(#${uid}-${r.id})`} fill="none" stroke={color} strokeLinejoin="round" strokeLinecap="round">
              <path d={r.land} fill={color} stroke="none" opacity={0.1} />
              {/* A brush run round the inside of the border, heaviest at the edge. */}
              {[40, 27, 14].map((wide) => <path key={wide} d={r.rim} strokeWidth={wide} opacity={0.17} />)}
            </g>
          )
        })}
        {shown.land && art.shapes.map(({ id, d, place: p }) => p.contested && <path key={id} d={d} fill={`url(#${uid}-dispute)`} />)}
        {!view.picture && <path d={art.coast} fill="none" stroke="var(--map-ink)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />}
        {shown.land && art.realms.map((r) => (
          <path key={r.id} d={r.borders} fill="none" stroke="var(--map-ink)" strokeWidth={1.4} strokeDasharray="7 4 1.5 4" strokeLinecap="round" opacity={0.75} />
        ))}

        {view.roads.map((r) => (
          <path key={`${r.a}-${r.b}`} d={line(road(at.get(r.a)!, at.get(r.b)!))} fill="none" stroke="var(--map-ink)" strokeWidth={1.3 * px} strokeDasharray={`${4 * px} ${4 * px}`} opacity={0.45} />
        ))}
        {shown.ground && !view.picture && <Scenery drawn={art.drawn} />}
        {rose && <Compass {...rose} />}
        <rect x={whole.x} y={whole.y} width={whole.w} height={whole.h} fill={`url(#${uid}-age)`} pointerEvents="none" />
        <g fill="none" stroke="var(--map-ink)" opacity={0.55} pointerEvents="none">
          <rect x={whole.x + 7} y={whole.y + 7} width={whole.w - 14} height={whole.h - 14} strokeWidth={2.5} />
          <rect x={whole.x + 13} y={whole.y + 13} width={whole.w - 26} height={whole.h - 26} strokeWidth={0.9} />
        </g>

        {shown.trade && view.trade.map((t) => (
          <path
            key={t.id} d={line(t.through.slice(1).flatMap((id, i) => road(at.get(t.through[i])!, at.get(id)!)))} fill="none" strokeLinejoin="round" strokeLinecap="round"
            className={t.state === 'OPEN' ? 'world-map-trade' : undefined}
            stroke={t.state === 'OPEN' ? 'var(--map-gold)' : t.state === 'BLOCKADED' ? 'var(--map-blood)' : 'var(--map-water-ink)'}
            strokeWidth={3 * px} strokeDasharray={t.state === 'OPEN' ? `${9 * px} ${6 * px}` : `${1 * px} ${7 * px}`}
            style={{ ['--dash' as string]: `${-15 * px}` }}
          />
        ))}

        {view.places.map((p) => (
          <g
            key={p.id} role="button" tabIndex={0} aria-pressed={selected === p.id} aria-label={sayPlace(view, p)}
            className="world-map-place cursor-pointer outline-none" opacity={fits(p) ? 1 : 0.2}
            onClick={(e) => { if (moving) return; e.stopPropagation(); if (!drag.current?.moved) onSelect(p.id) }}
            onMouseEnter={() => onHover(p.id)}
            onMouseLeave={() => onHover(null)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p.id) } }}
          >
            <circle cx={p.x} cy={p.y} r={Math.min(22 * px, REACH * 0.7)} fill="transparent" />
            <circle className="world-map-ring" cx={p.x} cy={p.y - 3 * px} r={(markOf(p) + 6) * px} fill="none" stroke="var(--map-blood)" strokeWidth={2 * px} opacity={selected === p.id ? 1 : 0} />
            <g transform={`translate(${p.x} ${p.y}) scale(${px})`}>
              {view.picture
                ? <circle r={4 + p.size} fill="var(--map-ink)" stroke="var(--map-land)" strokeWidth={2} />
                : <PlaceArt kind={placeKind(p.type, p.name)} size={p.size} fallen={p.condition === 'RUINED' || p.condition === 'ABANDONED'} />}
            </g>
            {p.here.length > 0 && (
              <path
                d={`M${p.x} ${p.y - (view.picture ? 9 + p.size : markOf(p) * 1.5 + 4) * px}l${-5 * px} ${-9 * px}h${10 * px}Z`}
                fill="var(--map-blood)" stroke="var(--map-land)" strokeWidth={1.5 * px}
              />
            )}
            {(p.npcsHere ?? []).length > 0 && (
              <circle
                cx={p.x + (view.picture ? 8 + p.size : markOf(p) + 4) * px}
                cy={p.y - 4 * px}
                r={4 * px}
                fill="var(--map-ink)" stroke="var(--map-land)" strokeWidth={1.2 * px}
              />
            )}
            {(p.npcsHere ?? []).length === 0 && (p.npcsLastKnown ?? []).length > 0 && (
              <circle
                cx={p.x + (view.picture ? 8 + p.size : markOf(p) + 4) * px}
                cy={p.y - 4 * px}
                r={4 * px}
                fill="var(--map-ink)" stroke="var(--map-land)" strokeWidth={1.2 * px}
                opacity={0.4}
              />
            )}
          </g>
        ))}

        <g pointerEvents="none">
          {names.map((n) => (
            <text
              className="font-display"
              key={n.key} x={n.x} y={n.y} textAnchor="middle" fontSize={n.size * px} fontWeight={n.look === 'place' ? 500 : 600}
              letterSpacing={{ place: 0, power: 0.6, region: 3, sea: 1.5 }[n.look] * px} fontStyle={n.look === 'power' || n.look === 'sea' ? 'italic' : 'normal'}
              fill={n.look === 'sea' ? 'var(--map-water-ink)' : 'var(--map-ink)'} opacity={n.look === 'region' ? 0.75 : 1} stroke={n.look === 'sea' ? 'var(--map-sea)' : 'var(--map-land)'} strokeWidth={3 * px} paintOrder="stroke" strokeLinejoin="round"
            >
              {n.text}
            </text>
          ))}
        </g>

        {hosts.map(({ army, ahead, x, y }) => {
          const color = colorOf(slot.get(army.factionId) ?? -1)
          return (
            <g key={army.factionId} pointerEvents="none">
              {ahead && (
                <path d={line(ahead)} fill="none" stroke={color} strokeWidth={2.5 * px} strokeDasharray={`${2 * px} ${5 * px}`} strokeLinecap="round" />
              )}
              <Banner x={x} y={y} px={px} color={color} army={army} />
            </g>
          )
        })}
        {moving && (
          <g pointerEvents="none" transform={`translate(${moving.to.x} ${moving.to.y}) scale(${px})`}>
            <path d="M0 0l-9 -16a10 10 0 1 1 18 0Z" fill="var(--map-blood)" stroke="var(--map-land)" strokeWidth={2} />
            <circle cy={-20} r={3.5} fill="var(--map-land)" />
          </g>
        )}
        {shown.armies && view.battles.map((b) => {
          const p = at.get(b.placeId)!
          return (
            <g key={`battle-${b.placeId}`} transform={`translate(${p.x - 20 * px} ${p.y - 14 * px}) scale(${px})`} pointerEvents="none">
              <path d={CROSSED} stroke="var(--map-land)" strokeWidth={5} strokeLinecap="round" fill="none" />
              <path d={CROSSED} stroke="var(--map-blood)" strokeWidth={2.2} strokeLinecap="round" fill="none" />
            </g>
          )
        })}
        {[...fighting].map((id) => {
          const p = at.get(id)!
          return <circle key={id} className="world-map-fight" cx={p.x} cy={p.y - 7 * px} r={23 * px} fill="none" stroke="var(--map-blood)" strokeWidth={2 * px} pointerEvents="none" />
        })}
      </svg>

      <div className="flex items-center justify-end gap-1 border-t border-myth-border bg-myth-surface p-1.5">
        {view.charted && !view.picture && <p className="mr-auto pl-2 text-xs text-myth-ink-faint">North is up</p>}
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

/** Two swords, crossed. */
const CROSSED = 'M-7 -7L7 7M7 -7L-7 7M-7 3L-3 7M7 3L3 7'

/** Half the room a place's drawing takes up. */
const markOf = (p: MapPlace) => 11 + p.size * 2.5

/** An army: a banner in its faction's color, with a notch for each step up in strength. */
function Banner({ x, y, px, color, army }: { x: number; y: number; px: number; color: string; army: MapArmy }) {
  const pips = { thin: 1, ready: 2, strong: 3 }[army.strength]
  return (
    <g transform={`translate(${x} ${y}) scale(${px})`} opacity={army.doing === 'HOME' ? 0.85 : 1}>
      <path d="M-8 -11h16v15l-8 6l-8 -6Z" fill={color} stroke="var(--map-ink)" strokeWidth={1.6} strokeLinejoin="round" />
      {Array.from({ length: pips }, (_, i) => (
        <rect key={i} x={-5} y={-7.5 + i * 4} width={10} height={2} fill="var(--map-land)" />
      ))}
    </g>
  )
}

interface Name { key: string; text: string; x: number; y: number; size: number; look: 'place' | 'power' | 'region' | 'sea' }

/** Names in order of how much they matter, leaving out any that would land on another. */
function placeNames(view: WorldMapView, at: Map<string, MapPlace>, box: Box, px: number, selected: string | null, shown: Record<Layer, boolean>, hosts: Spot[], fits: (p: MapPlace) => boolean): Name[] {
  const taken: Box[] = []
  const names: Name[] = []
  const add = (name: Name, must = false) => {
    const w = name.text.length * (name.size * (name.look === 'place' ? 0.56 : 0.66) + { place: 0, power: 0.6, region: 3, sea: 1.5 }[name.look]) * px
    const h = name.size * 1.25 * px
    const spot = { x: name.x - w / 2, y: name.y - h * 0.8, w, h }
    if (!must) {
      if (spot.x < box.x || spot.x + w > box.x + box.w || spot.y < box.y || spot.y + h > box.y + box.h) return
      if (taken.some((t) => spot.x < t.x + t.w && t.x < spot.x + spot.w && spot.y < t.y + t.h && t.y < spot.y + spot.h)) return
    }
    taken.push(spot)
    names.push(name)
  }
  for (const p of view.places) taken.push({ x: p.x - markOf(p) * px, y: p.y - markOf(p) * 1.4 * px, w: markOf(p) * 2 * px, h: (markOf(p) * 1.4 + 9) * px })
  for (const h of hosts) taken.push({ x: h.x - 9 * px, y: h.y - 12 * px, w: 18 * px, h: 24 * px })
  const under = (p: MapPlace): Name => ({ key: p.id, text: p.name, x: p.x, y: p.y + 24 * px, size: 13, look: 'place' })

  const chosen = selected ? at.get(selected) : null
  if (chosen && !chosen.written) add(under(chosen), true)
  if (shown.land) {
    for (const f of view.factions) {
      const held = view.places.filter((p) => p.holderId === f.id)
      if (held.length === 0) continue
      const mid = { x: held.reduce((t, p) => t + p.x, 0) / held.length, y: held.reduce((t, p) => t + p.y, 0) / held.length }
      const heart = [...held].sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0]
      const before = names.length
      for (const up of [-24, -38, 44]) {
        if (names.length > before) break
        add({ key: f.id, text: f.name, x: heart.x, y: heart.y + up * px, size: 14, look: 'power' })
      }
    }
  }
  const matters = (p: MapPlace) => (p.here.length > 0 ? 100 : 0) + (p.contested ? 50 : 0) + p.size
  for (const p of [...view.places].sort((a, b) => matters(b) - matters(a))) if (p !== chosen && !p.written && fits(p)) add(under(p))
  for (const s of view.seas) add({ key: `sea-${s.name}`, text: s.name, x: s.x, y: s.y, size: 13, look: 'sea' })
  // The names of regions go wherever they have room, over the middle of what is known of them.
  for (const region of new Set(view.places.flatMap((p) => p.region ?? []))) {
    const in_ = view.places.filter((p) => p.region === region)
    const mid = { x: in_.reduce((t, p) => t + p.x, 0) / in_.length, y: in_.reduce((t, p) => t + p.y, 0) / in_.length }
    const before = names.length
    for (const up of [0, -34, 40, -52, 58]) {
      if (names.length > before) break
      add({ key: `region-${region}`, text: region.toUpperCase(), x: mid.x, y: mid.y + up * px, size: 11, look: 'region' })
    }
  }
  return names
}

const nameIn = (view: WorldMapView, id: string | null) => view.factions.find((f) => f.id === id)?.name ?? null
const placeIn = (view: WorldMapView, id: string | null) => view.places.find((p) => p.id === id)?.name ?? null

function sayPlace(view: WorldMapView, p: MapPlace): string {
  const holder = nameIn(view, p.holderId)
  return [p.name, holder ? `held by ${holder}` : 'held by nobody you know of', p.contested && 'being fought over', p.here.length > 0 && `${list(p.here)} here`, (p.npcsHere ?? []).length > 0 && `${list(p.npcsHere)} here`, (p.npcsLastKnown ?? []).length > 0 && `${list(p.npcsLastKnown.map((n) => n.name))} last known here`].filter(Boolean).join(', ')
}

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

function sayArmy(view: WorldMapView, army: MapArmy): string {
  const at = placeIn(view, army.at)
  const next = placeIn(view, army.next)
  const bound = placeIn(view, army.bound)
  const against = army.against.length > 0 ? ` against ${list(army.against)}` : ''
  if (army.doing === 'HOME') return `At home in ${at}`
  if (army.doing === 'HOLDING') return `Holding at ${at}${against}`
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
      <dl className="mt-5 grid grid-cols-[2.75rem_1fr] items-center gap-y-2 border-t border-myth-border pt-4 text-xs text-myth-ink-muted">
        <Key says="Trade moving"><line x1="2" y1="8" x2="30" y2="8" stroke="var(--map-gold)" strokeWidth="3" strokeDasharray="8 5" strokeLinecap="round" /></Key>
        <Key says="Trade cut off"><line x1="2" y1="8" x2="30" y2="8" stroke="var(--map-blood)" strokeWidth="3" strokeDasharray="1 7" strokeLinecap="round" /></Key>
        <Key says="Land being fought over"><path d="M4 14L12 2M12 14L20 2M20 14L28 2" stroke="var(--map-blood)" strokeWidth="3" opacity="0.6" /></Key>
        <Key says="An army, with more bars the stronger it is"><g transform="translate(16 8.5) scale(0.75)"><path d="M-8 -11h16v15l-8 6l-8 -6Z" fill="var(--map-ink)" /><rect x="-5" y="-7.5" width="10" height="2" fill="var(--map-land)" /><rect x="-5" y="-3.5" width="10" height="2" fill="var(--map-land)" /></g></Key>
        <Key says="A battle not long ago"><path d={CROSSED} transform="translate(16 8) scale(0.8)" stroke="var(--map-blood)" strokeWidth="2.6" strokeLinecap="round" fill="none" /></Key>
        <Key says="Where characters are"><path d="M16 13l-5 -9h10Z" fill="var(--map-blood)" /></Key>
        <Key says="Where people you know are"><circle cx="16" cy="9" r="4" fill="var(--map-ink)" /></Key>
        <Key says="Where you last saw or heard of someone"><circle cx="16" cy="9" r="4" fill="var(--map-ink)" opacity="0.4" /></Key>
      </dl>
    </div>
  )
}

function Key({ says, children }: { says: string; children: React.ReactNode }) {
  return (
    <>
      <dt><svg aria-hidden="true" width="32" height="18" viewBox="0 -1 32 18" className="rounded-sm bg-[var(--map-land)]">{children}</svg></dt>
      <dd>{says}</dd>
    </>
  )
}

function lastKnownLine(n: { name: string; how: 'seen' | 'heard'; when: string; uncertain: boolean }) {
  const how = n.how === 'heard' ? 'Last heard of here' : 'Last seen here'
  return `${n.name}. ${how} ${n.when}${n.uncertain ? '. The word was unclear' : ''}.`
}

function PlacePeek({ view, place }: { view: WorldMapView; place: MapPlace }) {
  const holder = nameIn(view, place.holderId)
  return (
    <div className="rounded-lg border border-myth-border bg-myth-surface p-4 text-sm">
      <h3 className="font-display text-lg font-semibold text-myth-ink">{place.name}</h3>
      <p className="mt-2 text-myth-ink">{holder ? `Held by ${holder}` : 'Held by nobody you know of'}</p>
      {place.here.length > 0 && <p className="mt-1 text-myth-ink-muted">{list(place.here)} {place.here.length === 1 ? 'is' : 'are'} here</p>}
      {(place.npcsHere ?? []).length > 0 && <p className="mt-1 text-myth-ink-muted">{list(place.npcsHere)} {place.npcsHere.length === 1 ? 'is' : 'are'} here</p>}
      {(place.npcsLastKnown ?? []).map((n) => (
        <p key={n.name} className="mt-1 text-myth-ink-faint">{lastKnownLine(n)}</p>
      ))}
      {place.recent?.[0] && <p className="mt-2 text-myth-ink-muted">{place.recent[0]}</p>}
    </div>
  )
}

function PlaceCard({ campaignId, view, place, onClose, onMove }: { campaignId: string; view: WorldMapView; place: MapPlace; onClose: () => void; onMove?: () => void }) {
  const holder = nameIn(view, place.holderId)
  const war = view.wars.find((w) => w.placeId === place.id)
  const armies = view.armies.filter((a) => a.at === place.id || a.next === place.id || a.bound === place.id)
  const battle = view.battles.find((b) => b.placeId === place.id)
  const trade = view.trade.filter((t) => t.through[0] === place.id || t.through[t.through.length - 1] === place.id)
  const roads = view.roads.flatMap((r) => (r.a === place.id ? [r.b] : r.b === place.id ? [r.a] : []))
  const facts = [CONDITION[place.condition], place.stormy && 'Under a severe storm'].filter(Boolean)
  return (
    <div className="rounded-lg border border-myth-border bg-myth-surface p-4 text-sm">
      <h3 className="font-display text-lg font-semibold text-myth-ink">{place.name}</h3>
      <p className="text-myth-ink-faint first-letter:uppercase">
        {[place.type?.replace(/_/g, ' '), [place.region, place.landmass].filter((n, i, all) => n && all.indexOf(n) === i).join(', ')].filter(Boolean).join(' in ')}
      </p>
      {place.about && <p className="mt-3 text-myth-ink-muted">{place.about.length > 280 ? `${place.about.slice(0, 280).trimEnd()}…` : place.about}</p>}
      {!place.world && (
        <p className="mt-3 flex gap-2.5 text-myth-ink">
          {place.holderId && <Swatch view={view} id={place.holderId} />}
          <span>{holder ? `Held by ${holder}` : 'Held by nobody you know of'}</span>
        </p>
      )}
      {place.contested && (
        <p className="mt-1 text-myth-danger">
          {war ? `Being fought over in ${war.name}` : 'Its hold on this place is disputed'}
        </p>
      )}
      {facts.map((f) => <p key={f as string} className="mt-1 text-myth-ink-muted">{f}</p>)}
      {!view.lifted && KNOWN[place.known] && <p className="mt-1 italic text-myth-ink-faint">{KNOWN[place.known]}</p>}
      {place.here.length > 0 && <p className="mt-1 text-myth-gold">{list(place.here)} {place.here.length === 1 ? 'is' : 'are'} here</p>}
      {(place.npcsHere ?? []).length > 0 && <Part title="People here">{place.npcsHere.map((n) => <li key={n}>{n}</li>)}</Part>}
      {(place.npcsLastKnown ?? []).length > 0 && <Part title="Last known here">{place.npcsLastKnown.map((n) => <li key={n.name}>{lastKnownLine(n)}</li>)}</Part>}
      {(place.recent ?? []).length > 0 && <Part title="Lately">{place.recent.map((line) => <li key={line}>{line}</li>)}</Part>}
      {armies.length > 0 && (
        <Part title="Armies">
          {armies.map((a) => <li key={a.factionId}><span className="text-myth-ink">{nameIn(view, a.factionId)}.</span> {sayArmy(view, a)}.</li>)}
        </Part>
      )}
      {battle && <Part title="Fought not long ago"><li>{battle.says}.</li></Part>}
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
        {onMove && <Button variant="secondary" size="sm" onClick={onMove}>Move</Button>}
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
