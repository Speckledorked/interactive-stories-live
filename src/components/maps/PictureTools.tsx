// For the admin: a map picture of their own in place of the drawn one.

'use client'

import { useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import { authenticatedFetch } from '@/lib/clientAuth'
import type { Spot } from '@/lib/game/worldMap/layout'
import type { WorldMapView } from '@/lib/game/worldMap/view'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'

const LONGEST_SIDE = 2400
const MOST_BYTES = 4_000_000

/** Small enough to send, whatever they picked. */
async function shrink(file: File): Promise<Blob> {
  const picture = await createImageBitmap(file).catch(() => { throw new Error('That file could not be read as a picture.') })
  for (const [side, quality] of [[LONGEST_SIDE, 0.88], [LONGEST_SIDE, 0.7], [1600, 0.7]]) {
    const by = Math.min(1, side / Math.max(picture.width, picture.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(picture.width * by)
    canvas.height = Math.round(picture.height * by)
    const pen = canvas.getContext('2d')!
    // Behind anything see-through, since the format sent may have no such thing.
    pen.fillStyle = '#e8dcbc'
    pen.fillRect(0, 0, canvas.width, canvas.height)
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality))
    if (blob && blob.size <= MOST_BYTES) return blob
  }
  throw new Error('That picture is too large.')
}

const many = (n: number) => (n === 1 ? 'One place' : `${n} places`)

export function PictureTools({ campaignId, view, query, onChange }: {
  campaignId: string; view: WorldMapView; query: string; onChange: (view: WorldMapView) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<{ busy?: 'in' | 'out'; says?: string; failed?: boolean }>({})
  const [sure, setSure] = useState(false)

  const send = async (busy: 'in' | 'out', init: () => Promise<RequestInit>, say: (body: any) => string) => {
    setState({ busy })
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-map/picture${query}`, await init())
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error)
      onChange(body.map)
      setState({ says: say(body) })
    } catch (error) {
      setState({ failed: true, says: error instanceof Error && error.message ? error.message : 'That did not work just now. Nothing has changed.' })
    }
  }
  const put = (file: File) => send('in',
    async () => { const body = await shrink(file); return { method: 'PUT', headers: { 'Content-Type': body.type }, body } },
    (r) => r.unread
      ? 'Your map is in, but the names on it could not be read. Every place is put on by estimate, so check them and move any that are wrong.'
      : `Your map is in. ${r.pinned === 0 ? 'None of your places were found by name on it' : `${many(r.pinned)} found by name on it`}${r.estimated > 0 ? `, and ${r.estimated} put on by estimate. Pick a place to move it` : ''}.`)

  return (
    <div className="mt-4 rounded-lg border border-myth-border bg-myth-surface p-4 text-sm">
      <p className="text-myth-ink">{view.picture ? 'This is your own map picture.' : 'Have a map of your own?'}</p>
      <p className="mt-1 text-myth-ink-muted">
        {view.picture
          ? 'Pick a place and choose Move to put it somewhere else. Roads and journeys follow. Players see only the parts their characters know.'
          : 'Use a picture from a book, a wiki or your own hand. Places named on it are put where it has them, roads and journeys follow, and players see only the parts their characters know.'}
      </p>
      <input
        ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label="Map picture"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) put(file) }}
      />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="secondary" size="sm" disabled={!!state.busy} onClick={() => input.current?.click()}>
          {state.busy === 'in' ? 'Putting it in…' : view.picture ? 'Replace it' : 'Choose a picture'}
        </Button>
        {view.picture && !sure && <Button variant="ghost" size="sm" disabled={!!state.busy} onClick={() => setSure(true)}>Remove it</Button>}
        {view.picture && sure && (
          <>
            <Button variant="danger" size="sm" disabled={!!state.busy} onClick={() => { setSure(false); send('out', async () => ({ method: 'DELETE' }), () => 'Your picture is gone. Places stay where they were, on a drawn map.') }}>
              Yes, remove it
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSure(false)}>Keep it</Button>
          </>
        )}
      </div>
      <p role="status" className={`mt-2 ${state.failed ? 'text-myth-danger' : 'text-myth-ink-muted'}`}>{state.says}</p>
    </div>
  )
}

/** Moving one place: tap the map or step it along, then put it down. */
export function MoveBar({ campaignId, name, placeId, to, query, onStep, onDone }: {
  campaignId: string; name: string; placeId: string; to: Spot; query: string
  onStep: (dx: number, dy: number) => void; onDone: (view: WorldMapView | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const save = async () => {
    setBusy(true)
    setFailed('')
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-map${query}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ placeId, ...to }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error)
      onDone(body.map)
    } catch (error) {
      setFailed(error instanceof Error && error.message ? error.message : 'It could not be moved just now.')
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-myth-accent bg-myth-surface p-4 text-sm">
      <p className="text-myth-ink">Moving {name}</p>
      <p className="mt-1 text-myth-ink-muted">Tap the map where it belongs, or step it along.</p>
      <div className="mt-3 flex gap-2">
        {([[ArrowLeft, 'left', -10, 0], [ArrowUp, 'up', 0, -10], [ArrowDown, 'down', 0, 10], [ArrowRight, 'right', 10, 0]] as const).map(([icon, way, dx, dy]) => (
          <IconButton key={way} icon={icon} label={`Move ${way}`} variant="secondary" onClick={() => onStep(dx, dy)} />
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={save}>{busy ? 'Moving…' : 'Put it here'}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDone(null)}>Cancel</Button>
      </div>
      <p role="status" className="mt-2 text-myth-danger">{failed}</p>
    </div>
  )
}
