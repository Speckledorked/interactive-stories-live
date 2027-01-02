// Deleting a character, and putting one back.
//
// The character really goes, so nothing in the game can trip over somebody who
// is not there. Everything that goes with it is copied first. What that means
// is read from the database's own foreign keys, not listed here, so a table
// added next year is kept as well without anybody remembering to.

import { playerName } from '@/lib/playerName'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

export const KEPT_DAYS = 30
const DAY_MS = 86_400_000
const WITHIN = { timeout: 30_000, maxWait: 10_000 }

type Tx = Prisma.TransactionClient
type Row = Record<string, unknown>
interface ForeignKey { child: string; column: string; parent: string; target: string; rule: string; nullable: boolean }
interface Kept {
  /** Rows that were deleted, the character first. */
  rows: { table: string; row: Row }[]
  /** Rows that stayed and only lost their hold on one of those. */
  links: { table: string; column: string; key: Row; value: string }[]
}

const quoted = (name: string) => Prisma.raw(`"${name.replace(/"/g, '""')}"`)
const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
const keptSince = () => new Date(Date.now() - KEPT_DAYS * DAY_MS)

async function foreignKeys(tx: Tx): Promise<ForeignKey[]> {
  return tx.$queryRaw<ForeignKey[]>`
    SELECT child.relname::text AS child, a.attname::text AS column, parent.relname::text AS parent, b.attname::text AS target,
           c.confdeltype::text AS rule, NOT a.attnotnull AS nullable
    FROM pg_constraint c
    JOIN pg_class child ON child.oid = c.conrelid
    JOIN pg_class parent ON parent.oid = c.confrelid
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND c.connamespace = current_schema()::regnamespace AND cardinality(c.conkey) = 1
    ORDER BY c.conname`
}

/** Table to the columns that name one of its rows. */
async function primaryKeys(tx: Tx): Promise<Map<string, string[]>> {
  const found = await tx.$queryRaw<{ table: string; columns: string[] }[]>`
    SELECT t.relname::text AS table, array_agg(a.attname::text ORDER BY a.attnum) AS columns
    FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(i.indkey)
    WHERE i.indisprimary AND t.relnamespace = current_schema()::regnamespace GROUP BY 1`
  return new Map(found.map((f) => [f.table, f.columns]))
}

async function everythingWith(tx: Tx, characterId: string): Promise<Kept> {
  const [keys, primary] = [await foreignKeys(tx), await primaryKeys(tx)]
  const keyOf = (table: string, row: Row): Row => Object.fromEntries((primary.get(table) ?? []).map((c) => [c, row[c]]))
  const pick = async (table: string, column: string, values: string[]) =>
    (await tx.$queryRaw<{ row: Row }[]>`SELECT to_jsonb(t) AS row FROM ${quoted(table)} t WHERE t.${quoted(column)}::text = ANY(${values})`).map((r) => r.row)

  const kept: Kept = { rows: [], links: [] }
  const seen = new Set<string>()
  let found = [{ table: 'Character', rows: await pick('Character', 'id', [characterId]) }]
  while (found.length > 0) {
    const next: typeof found = []
    for (const { table, rows } of found) {
      const fresh = rows.filter((row) => {
        const name = `${table} ${JSON.stringify(keyOf(table, row))}`
        return !seen.has(name) && seen.add(name)
      })
      if (fresh.length === 0) continue
      kept.rows.push(...fresh.map((row) => ({ table, row })))
      for (const key of keys.filter((k) => k.parent === table)) {
        const values = fresh.map((row) => text(row[key.target])).filter((v): v is string => v !== null)
        const children = await pick(key.child, key.column, values)
        if (key.rule === 'c') next.push({ table: key.child, rows: children })
        else if (key.rule === 'n') {
          kept.links.push(...children.map((row) => ({ table: key.child, column: key.column, key: keyOf(key.child, row), value: text(row[key.column])! })))
        }
      }
    }
    found = next
  }
  return kept
}

/** Take a character out of the game, keeping what it takes to undo that. False when it has already gone. */
export async function deleteCharacter(characterId: string, deletedById: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Character" WHERE id = ${characterId} FOR UPDATE`
    const found = await tx.character.findUnique({ where: { id: characterId }, select: { campaignId: true, userId: true, name: true } })
    if (!found) return false
    const { campaignId, userId, name } = found
    const contents = await everythingWith(tx, characterId)
    await tx.deletedCharacter.create({ data: { id: characterId, campaignId, userId, name, deletedById, contents: contents as unknown as Prisma.InputJsonValue } })
    await tx.character.delete({ where: { id: characterId } })
    return true
  }, WITHIN)
}

export interface DeletedOne { id: string; name: string; deletedAt: Date; deletedBy: string | null; mine: boolean }

/** The ones this person may bring back: their own, or anybody's if they run the campaign. */
export async function deletedCharacters(campaignId: string, viewer: { userId: string; runsIt: boolean }): Promise<DeletedOne[]> {
  const found = await prisma.deletedCharacter.findMany({
    where: { campaignId, deletedAt: { gte: keptSince() }, ...(viewer.runsIt ? {} : { userId: viewer.userId }) },
    select: { id: true, name: true, userId: true, deletedAt: true, deletedById: true, deletedBy: { select: { name: true } } },
    orderBy: [{ deletedAt: 'desc' }, { id: 'asc' }],
  })
  return found.map(({ id, name, userId, deletedAt, deletedById, deletedBy }) => ({
    id, name, deletedAt, mine: userId === viewer.userId,
    deletedBy: deletedById === viewer.userId ? 'you' : deletedBy ? playerName(deletedBy) : null,
  }))
}

/**
 * Put one back as it was. The world has moved on since, so whatever pointed at
 * something that no longer exists goes without it, and nothing already in its
 * place is overwritten. False when there is none here this person may bring back.
 */
export async function bringBack(campaignId: string, characterId: string, viewer: { userId: string; runsIt: boolean }): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "DeletedCharacter" WHERE id = ${characterId} FOR UPDATE`
    const gone = await tx.deletedCharacter.findFirst({
      where: { id: characterId, campaignId, deletedAt: { gte: keptSince() }, ...(viewer.runsIt ? {} : { userId: viewer.userId }) },
      select: { contents: true },
    })
    if (!gone) return false
    await putBack(tx, gone.contents as unknown as Kept)
    await tx.deletedCharacter.delete({ where: { id: characterId } })
    return true
  }, WITHIN)
}

async function putBack(tx: Tx, { rows, links }: Kept): Promise<void> {
  const keys = await foreignKeys(tx)
  const columns = await insertable(tx)
  const exists = async (table: string, column: string, value: string) =>
    (await tx.$queryRaw<unknown[]>`SELECT 1 FROM ${quoted(table)} t WHERE t.${quoted(column)}::text = ${value} LIMIT 1`).length > 0

  // An action nobody had answered belongs to a moment that has passed.
  let waiting = rows.filter(({ table, row }) => columns.has(table) && !(table === 'PlayerAction' && row.status === 'pending'))
  // Rows point at each other, so each goes in once all it points at is there.
  // When nothing more can, what is missing is not coming, and is let go.
  for (let lettingGo = false; waiting.length > 0;) {
    const left: typeof waiting = []
    for (const item of waiting) {
      const missing: ForeignKey[] = []
      for (const key of keys.filter((k) => k.child === item.table)) {
        const value = text(item.row[key.column])
        if (value !== null && !(await exists(key.parent, key.target, value))) missing.push(key)
      }
      if (missing.length > 0 && !(lettingGo && missing.every((k) => k.nullable))) { left.push(item); continue }
      const row = { ...item.row, ...Object.fromEntries(missing.map((k) => [k.column, null])) }
      const names = Prisma.join(columns.get(item.table)!.filter((c) => c in row).map(quoted))
      await tx.$executeRaw`INSERT INTO ${quoted(item.table)} (${names}) SELECT ${names} FROM jsonb_populate_record(NULL::${quoted(item.table)}, ${JSON.stringify(row)}::jsonb) ON CONFLICT DO NOTHING`
    }
    const stuck = left.length === waiting.length
    if (stuck && lettingGo) break
    lettingGo = stuck
    waiting = left
  }

  for (const { table, column, key, value } of links) {
    const target = keys.find((k) => k.child === table && k.column === column)
    if (!target || Object.keys(key).length === 0 || !(await exists(target.parent, target.target, value))) continue
    const same = Prisma.join(Object.entries(key).map(([c, v]) => Prisma.sql`${quoted(c)}::text = ${text(v)}`), ' AND ')
    // Only where nobody has taken the place since.
    await tx.$executeRaw`UPDATE ${quoted(table)} SET ${quoted(column)} = ${value} WHERE ${same} AND ${quoted(column)} IS NULL`
  }
}

/** Columns that can be written: a generated one works itself out. */
async function insertable(tx: Tx): Promise<Map<string, string[]>> {
  const found = await tx.$queryRaw<{ table: string; columns: string[] }[]>`
    SELECT t.relname::text AS table, array_agg(a.attname::text ORDER BY a.attnum) AS columns
    FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid
    WHERE t.relnamespace = current_schema()::regnamespace AND t.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
    GROUP BY 1`
  return new Map(found.map((f) => [f.table, f.columns]))
}

/** Once a day, for the ones it is too late to bring back. */
export async function forgetOldDeletions(): Promise<number> {
  return (await prisma.deletedCharacter.deleteMany({ where: { deletedAt: { lt: keptSince() } } })).count
}
