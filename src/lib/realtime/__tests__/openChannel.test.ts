// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), options: [] as any[], channels: new Map<string, any>() }))

vi.mock('pusher-js', () => ({
  default: vi.fn().mockImplementation(function (this: any, _key: string, options: any) {
    made.options.push(options)
    this.subscribe = made.subscribe
    this.unsubscribe = made.unsubscribe
  }),
}))

function channel() {
  const handlers: Array<[string, (data: unknown) => void]> = []
  return {
    bind: (event: string, handler: any) => { handlers.push([event, handler]) },
    unbind: (event: string, handler: any) => {
      const at = handlers.findIndex(([e, h]) => e === event && h === handler)
      if (at >= 0) handlers.splice(at, 1)
    },
    say: (event: string) => handlers.filter(([e]) => e === event).forEach(([, h]) => h({})),
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  made.channels.clear()
  made.options.length = 0
  vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'key')
  vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'us2')
  made.subscribe.mockImplementation((name: string) => {
    if (!made.channels.has(name)) made.channels.set(name, channel())
    return made.channels.get(name)
  })
})

describe('openChannel', () => {
  it('connects once, asking for the signed grant private channels need', async () => {
    const { openChannel } = await import('../pusher-client')
    openChannel('private-campaign-a')
    openChannel('private-user-b')
    expect(made.options).toEqual([expect.objectContaining({ authEndpoint: '/api/pusher/auth' })])
  })

  it('leaves the others listening when one closes, and unsubscribes after the last', async () => {
    const { openChannel } = await import('../pusher-client')
    const chat = openChannel('private-campaign-a')!
    const turns = openChannel('private-campaign-a')!
    const heard = { chat: vi.fn(), turns: vi.fn() }
    chat.bind('scene:resolved', heard.chat)
    turns.bind('scene:resolved', heard.turns)

    turns.close()
    turns.close()
    made.channels.get('private-campaign-a').say('scene:resolved')
    expect(heard.turns).not.toHaveBeenCalled()
    expect(heard.chat).toHaveBeenCalledTimes(1)
    expect(made.unsubscribe).not.toHaveBeenCalled()

    chat.close()
    expect(made.unsubscribe).toHaveBeenCalledExactlyOnceWith('private-campaign-a')
  })

  it('gives nothing when live updates are not set up', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', '')
    const { openChannel } = await import('../pusher-client')
    expect(openChannel('private-campaign-a')).toBeNull()
  })
})
