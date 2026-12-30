// Vercel Blob storage for character and NPC portraits.

import { del, put } from '@vercel/blob'
import type { PortraitKind } from '@/lib/game/portraitTypes'

/**
 * Uploads a portrait and returns its public URL. Unlike a banner, a portrait
 * can be repainted, and blob URLs are cached, so every version gets a path of
 * its own. Throws on failure.
 */
export async function uploadPortrait(
  kind: PortraitKind,
  id: string,
  imageBuffer: Buffer,
  contentType: string
): Promise<string> {
  const extension = contentType.replace('image/', '').replace('jpeg', 'jpg')
  const blob = await put(`portraits/${kind}/${id}-${Date.now()}.${extension}`, imageBuffer, {
    access: 'public',
    contentType,
  })
  return blob.url
}

/** Best effort: a leftover file is harmless. */
export async function deletePortrait(url: string): Promise<void> {
  await del(url).catch((error) => console.error('Failed to delete an old portrait:', error))
}
