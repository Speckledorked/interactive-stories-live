// src/lib/game/tick/warExhaustion.ts
//
// How long two factions need before they can fight again. Read by the world's
// own wars (warTick.ts) and by a player giving orders (command.ts).

/** A war that has already been fought and settled, as the DB records it. */
export interface ResolvedWar {
  attackerFactionId: string
  defenderFactionId: string
  resolvedTurn: number | null
  /** 'attacker' | 'defender' | 'stalemate' — who prevailed. */
  outcome: string | null
}

/**
 * How long a faction stays war-weary after a war it won or drew.
 *
 * Set against WAR_MAX_DURATION (10) rather than picked from nowhere: a
 * shorter window than a war typically runs would let a pair spend most of
 * their existence fighting, which is the symptom this fixes.
 */
export const WAR_EXHAUSTION_TURNS = 6

/**
 * How long the side that LOST waits. Longer, because that is the whole
 * point of this being history rather than a flat cooldown — the OUTCOME of
 * a past war changes a future decision, not merely the fact that one
 * happened. A faction that was beaten does not come straight back.
 */
export const WAR_DEFEAT_EXHAUSTION_TURNS = 12

/**
 * Turns of war-weariness left between two factions, 0 if they are free to
 * fight again.
 *
 * Pure. `prospectiveAttackerId` matters because the window depends on who
 * lost: the loser of the last war waits roughly twice as long as the winner.
 */
export function warExhaustionRemaining(
  priorWars: ResolvedWar[],
  prospectiveAttackerId: string,
  defenderId: string,
  currentTurn: number
): number {
  if (!Array.isArray(priorWars) || priorWars.length === 0) return 0

  const between = priorWars.filter(
    (w) =>
      typeof w?.resolvedTurn === 'number' &&
      ((w.attackerFactionId === prospectiveAttackerId && w.defenderFactionId === defenderId) ||
        (w.attackerFactionId === defenderId && w.defenderFactionId === prospectiveAttackerId))
  )
  if (between.length === 0) return 0

  const latest = between.reduce((a, b) => ((b.resolvedTurn ?? 0) > (a.resolvedTurn ?? 0) ? b : a))
  const endedTurn = latest.resolvedTurn ?? 0

  // Did the faction now contemplating an attack lose that war? A stalemate
  // has no loser, so both sides get the shorter window.
  const attackerLost =
    (latest.attackerFactionId === prospectiveAttackerId && latest.outcome === 'defender') ||
    (latest.defenderFactionId === prospectiveAttackerId && latest.outcome === 'attacker')

  const window = attackerLost ? WAR_DEFEAT_EXHAUSTION_TURNS : WAR_EXHAUSTION_TURNS
  const elapsed = currentTurn - endedTurn
  // A negative elapsed means the recorded turn is ahead of the current one
  // — corrupt data rather than a real future war. Treat it as fully spent
  // rather than blocking the pair indefinitely.
  if (!Number.isFinite(elapsed) || elapsed < 0) return 0

  return Math.max(0, window - elapsed)
}
