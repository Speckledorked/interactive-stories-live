// Vercel Blob storage for map pictures an admin brings. The address is never
// sent to a browser: the file shows the whole map, and each viewer gets only
// what their character knows (worldMap/pictureFile.ts).

import { del, put } from '@vercel/blob'

/** A path nobody could guess, and a new one every time. Throws on failure. */
export async function uploadMapPicture(campaignId: string, image: Buffer): Promise<string> {
  const blob = await put(`campaign-maps/${campaignId}.webp`, image, { access: 'public', contentType: 'image/webp', addRandomSuffix: true })
  return blob.url
}

/** Throws when it is not there. */
export async function fetchMapPicture(url: string): Promise<Buffer> {
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`Map picture could not be fetched: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** Best effort: a leftover file is harmless. */
export async function deleteMapPicture(url: string): Promise<void> {
  await del(url).catch((error) => console.error('Failed to delete an old map picture:', error))
}
