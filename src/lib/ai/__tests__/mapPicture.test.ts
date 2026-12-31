import { beforeEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'

vi.mock('../chatCompletion', () => ({ callChatCompletion: vi.fn() }))
vi.mock('../provider', async (original) => ({ ...(await original<object>()), chatApiKey: () => 'k' }))
import { callChatCompletion } from '../chatCompletion'
import { parseNames, readMapPicture } from '../mapPicture'

beforeEach(() => vi.clearAllMocks())
const seen = { width: 100, height: 50 }, full = { width: 1000, height: 500 }

it('carries what was seen to the size of the picture, and drops what cannot be', () => {
  const p = (name: unknown, x: unknown, y: unknown) => ({ name, x, y })
  expect(parseNames({ places: [p('Vale', 10, 20), p('Off', 101, 5), p('', 1, 1), p('Bridge', 1, 1), p('The Bridge', 9, 9), p('Bad', '4', 4)] }, seen, full))
    .toEqual([{ name: 'Vale', x: 100, y: 200 }])
  expect(parseNames({}, seen, full)).toBeNull()
  expect(parseNames({ places: [] }, seen, full)).toEqual([])
})

it('looks at a smaller copy, and says so when it could not look', async () => {
  const image = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#fff' } }).webp().toBuffer()
  vi.mocked(callChatCompletion).mockResolvedValueOnce({ ok: true, usage: {}, content: '{"places":[{"name":"Vale","x":780,"y":390}]}' })
  expect(await readMapPicture(image, { width: 2400, height: 1200 }, ['Vale'])).toEqual([{ name: 'Vale', x: 1200, y: 600 }])
  expect(vi.mocked(callChatCompletion).mock.calls[0][0].image?.contentType).toBe('image/webp')
  vi.mocked(callChatCompletion).mockResolvedValueOnce({ ok: false, status: 500 })
  expect(await readMapPicture(image, { width: 2400, height: 1200 }, [])).toBeNull()
})
