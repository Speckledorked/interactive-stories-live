'use client'

import { SectionHeader } from '@/components/ui/section-header'
import type { CampaignAdmin } from './useCampaignAdmin'

export function MapSection({ admin }: { admin: CampaignAdmin }) {
  const { factions, locations } = admin

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Map"
        description="How the world's factions relate to each other, and who holds which locations — a bird's-eye view built from live faction/location data, not a drawn map."
      />
      <div className="rounded-lg border border-myth-border bg-myth-surface p-5">
        <h3 className="font-semibold text-myth-ink mb-1">Faction Relationships</h3>
        <p className="text-xs text-myth-ink-faint mb-4">
          Red dashed = rival, green solid = ally. Only active factions are shown.
        </p>
        {(() => {
          const activeFactions = factions.filter((f) => f.isActive !== false)
          if (activeFactions.length === 0) {
            return <p className="text-sm text-myth-ink-faint italic">No active factions yet.</p>
          }
          const center = 160
          const radius = 120
          const positions = activeFactions.map((f, i) => {
            const angle = (2 * Math.PI * i) / activeFactions.length - Math.PI / 2
            return { id: f.id, name: f.name, x: center + radius * Math.cos(angle), y: center + radius * Math.sin(angle) }
          })
          const posById = new Map(positions.map((p) => [p.id, p]))
          const edges: Array<{ from: string; to: string; type: 'RIVAL' | 'ALLY' }> = []
          const seenPairs = new Set<string>()
          for (const f of activeFactions) {
            const rels = f.relationships || {}
            for (const [otherId, rel] of Object.entries(rels)) {
              if (!posById.has(otherId)) continue
              const key = [f.id, otherId].sort().join(':')
              if (seenPairs.has(key)) continue
              seenPairs.add(key)
              edges.push({ from: f.id, to: otherId, type: rel.type })
            }
          }
          return (
            <svg viewBox="0 0 320 320" className="w-full max-w-md mx-auto">
              {edges.map((e, i) => {
                const a = posById.get(e.from)!
                const b = posById.get(e.to)!
                return (
                  <line
                    key={i}
                    x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    stroke={e.type === 'RIVAL' ? '#dc2626' : '#22c55e'}
                    strokeWidth={2}
                    strokeDasharray={e.type === 'RIVAL' ? '5 4' : undefined}
                    opacity={0.75}
                  />
                )
              })}
              {positions.map((p) => (
                <g key={p.id}>
                  <circle cx={p.x} cy={p.y} r={24} fill="#1c1410" stroke="#a8703a" strokeWidth={1.5} />
                  <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize={9} fill="#f2c98a">
                    {p.name.length > 10 ? p.name.slice(0, 9) + '…' : p.name}
                  </text>
                </g>
              ))}
            </svg>
          )
        })()}
      </div>

      <div className="rounded-lg border border-myth-border bg-myth-surface p-5">
        <h3 className="font-semibold text-myth-ink mb-3">Territory</h3>
        {locations.length === 0 ? (
          <p className="text-sm text-myth-ink-faint italic">No locations tracked yet.</p>
        ) : (
          <div className="space-y-3">
            {factions
              .filter((f) => locations.some((l) => l.ownerFactionId === f.id))
              .map((f) => (
                <div key={f.id}>
                  <h4 className="text-sm font-semibold text-myth-ink">{f.name}</h4>
                  <p className="text-xs text-myth-ink-muted">
                    {locations.filter((l) => l.ownerFactionId === f.id).map((l) => l.name).join(', ')}
                  </p>
                </div>
              ))}
            {locations.some((l) => !l.ownerFactionId) && (
              <div>
                <h4 className="text-sm font-semibold text-myth-ink-faint">Unclaimed</h4>
                <p className="text-xs text-myth-ink-muted">
                  {locations.filter((l) => !l.ownerFactionId).map((l) => l.name).join(', ')}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
