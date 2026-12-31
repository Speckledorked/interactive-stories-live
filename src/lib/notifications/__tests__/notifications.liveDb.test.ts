import { describe, it, expect, afterAll, beforeAll } from 'vitest'

const RUN = process.env.RUN_DB_TESTS === '1'

describe.skipIf(!RUN)('working through notifications (live DB)', () => {
  const stamp = `${Date.now()}-${process.pid}`
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute))
  let mine = ''
  let other = ''
  let prisma: typeof import('@/lib/prisma').prisma
  let service: typeof import('../notification-service').NotificationService

  beforeAll(async () => {
    ;({ prisma } = await import('@/lib/prisma'))
    ;({ NotificationService: service } = await import('../notification-service'))
    const user = (name: string) => prisma.user.create({ data: { email: `${name}-${stamp}@example.test`, password: 'x' } })
    mine = (await user('mine')).id
    other = (await user('other')).id
    await prisma.notification.createMany({
      data: [mine, other].flatMap((userId) =>
        [0, 1, 2, 3, 4].map((n) => ({
          userId, title: `t${n}`, message: '', createdAt: at(n),
          type: n % 2 ? ('MENTION' as const) : ('WORLD_EVENT' as const),
        }))
      ),
    })
  })
  afterAll(async () => { await prisma.user.deleteMany({ where: { id: { in: [mine, other] } } }) })

  const titles = async (view: 'inbox' | 'unread' | 'archived', userId = mine) =>
    (await service.list(userId, { view }, 50)).map((n) => n.title)

  it('pages, archives, restores and deletes only what was asked for', async () => {
    const first = await service.list(mine, { view: 'inbox' }, 2)
    expect(first.map((n) => n.title)).toEqual(['t4', 't3'])
    expect((await service.list(mine, { view: 'inbox' }, 2, first[1].id)).map((n) => n.title)).toEqual(['t2', 't1'])

    // Everything of one kind, but not what arrived after the list was read.
    expect(await service.apply(mine, 'archive', { view: 'inbox', kind: 'world', until: at(3) })).toBe(2)
    expect(await titles('archived')).toEqual(['t2', 't0'])
    expect(await titles('inbox')).toEqual(['t4', 't3', 't1'])

    const archived = await service.list(mine, { view: 'archived' }, 50)
    await service.apply(mine, 'restore', { ids: [archived[0].id] })
    expect(await titles('inbox')).toEqual(['t4', 't3', 't2', 't1'])
    expect(await titles('unread')).toEqual(['t4', 't3', 't1'])
    await service.apply(mine, 'unread', { ids: [archived[0].id] })
    expect(await service.getUnreadCount(mine)).toBe(4)

    // Another person's id does nothing.
    const [theirs] = await service.list(other, { view: 'inbox' }, 1)
    expect(await service.apply(mine, 'delete', { ids: [theirs.id] })).toBe(0)

    expect(await service.apply(mine, 'delete', { view: 'inbox', until: at(9) })).toBe(4)
    expect(await titles('archived')).toEqual(['t0'])
    expect(await titles('unread', other)).toHaveLength(5)
  })
})
