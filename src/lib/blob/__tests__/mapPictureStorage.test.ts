import { afterEach, expect, it, vi } from 'vitest'
vi.mock('@vercel/blob', () => ({ put: vi.fn(async () => ({ url: 'https://b/x' })), del: vi.fn() }))
import { del, put } from '@vercel/blob'
import { deleteMapPicture, fetchMapPicture, uploadMapPicture } from '../mapPictureStorage'

afterEach(() => vi.unstubAllGlobals())

it('gives every picture an address nobody could guess', async () => {
  expect(await uploadMapPicture('c1', Buffer.from('x'))).toBe('https://b/x')
  expect(put).toHaveBeenCalledWith('campaign-maps/c1.webp', expect.anything(), expect.objectContaining({ addRandomSuffix: true }))
})
it('throws when the file is not there, and does not when one cannot be deleted', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
  await expect(fetchMapPicture('u')).rejects.toThrow('404')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(del).mockRejectedValueOnce(new Error('no'))
  await expect(deleteMapPicture('u')).resolves.toBeUndefined()
})
