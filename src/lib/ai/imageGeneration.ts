// src/lib/ai/imageGeneration.ts
// #96: scene illustration — one generated image per resolved scene.
//
// Two responsibilities, deliberately kept separate:
//  1. buildScenePrompt — pure, deterministic. The scene's own resolved
//     narration IS the illustration brief; no separate AI call is spent
//     just to build a prompt (unlike, say, a dedicated prompt-refinement
//     step — add one later only if quality actually demands it).
//  2. generateSceneImage — the real API call + cost tracking. Fails
//     CLOSED (throws) on any error: the caller (imageGenQueue.ts) owns
//     retry/failure bookkeeping the same way processResolutionJob does
//     for the main narrative call, so this function's only job is "make
//     the real request or say why it couldn't."
//
// Both providers return base64 image data. The gateway path was run against
// the live endpoint on 2026-12-30.

import OpenAI from 'openai'
import { AI_MODELS } from './models'
import { recordAICost } from './cost-tracker'
import { aiBaseUrl, chatApiKey, usingGateway } from './provider'
import { truncateWithEllipsis } from '@/lib/format'

// Built per call because the provider is chosen from the environment at call
// time (see provider.ts).
function imageClient(): OpenAI {
  return new OpenAI({ apiKey: chatApiKey(), baseURL: aiBaseUrl() })
}

// Bounded well below OpenAI's own prompt length ceiling — an illustration
// brief doesn't need or want a full scene dump, just the vivid parts.
const PROMPT_MAX_CHARS = 900
const IMAGE_STYLE_SUFFIX = 'Digital painting, atmospheric, cinematic lighting. No text or watermarks.'

export interface ScenePromptInput {
  sceneIntroText: string
  sceneResolutionText: string | null
}

/**
 * Pure — no DB access, no AI call, safe to unit test directly. Prefers the
 * scene's resolved narration (what actually happened), falling back to its
 * intro text (never produce an empty prompt).
 *
 * This chain used to include `scene.framing` between the two, and prefixed a
 * `Setting: …` note from `scene.location` — both columns that NOTHING ever
 * wrote (confirmed against production: zero non-null values across every
 * scene). The fallback could never fire and the setting note never rendered;
 * both reads were removed with the columns rather than left as dead
 * reassurance.
 */
export function buildScenePrompt(scene: ScenePromptInput): string {
  const narrative = (scene.sceneResolutionText || scene.sceneIntroText || '').trim()
  const body = truncateWithEllipsis(narrative, PROMPT_MAX_CHARS)
  return `${body} ${IMAGE_STYLE_SUFFIX}`.trim()
}

export interface GeneratedImage {
  imageBuffer: Buffer
  contentType: string
}

/** WebP at a tenth of the PNG's weight; the original if conversion fails. */
async function compress(original: Buffer): Promise<GeneratedImage> {
  try {
    const { default: sharp } = await import('sharp')
    const imageBuffer = await sharp(original).webp({ quality: 80 }).toBuffer()
    return { imageBuffer, contentType: 'image/webp' }
  } catch (error) {
    console.error('Image compression failed, storing the original:', error)
    return { imageBuffer: original, contentType: 'image/png' }
  }
}

/**
 * Makes the real request. Throws on failure — callers own retries and status
 * bookkeeping. Cost is recorded either way.
 */
async function generateImage(
  prompt: string,
  tracking: { campaignId: string; requestType: string; sceneId?: string },
  gatewaySize = '1536x864'
): Promise<GeneratedImage> {
  const model = AI_MODELS.IMAGE
  const startTime = Date.now()
  let success = false
  try {
    const response = await imageClient().images.generate({
      model,
      prompt,
      n: 1,
      ...(usingGateway()
        ? {
            size: gatewaySize,
            response_format: 'b64_json',
            // Prompts are built from players' stories.
            providerOptions: { gateway: { disallowPromptTraining: true } },
          }
        : { size: '1024x1024' }),
      // The SDK's types cover only OpenAI's own sizes and options.
    } as OpenAI.Images.ImageGenerateParams)

    const b64 = response.data?.[0]?.b64_json
    if (!b64) {
      throw new Error('Image generation returned no image data')
    }

    success = true
    return await compress(Buffer.from(b64, 'base64'))
  } finally {
    // A cost-tracking failure must never mask the real generation result.
    await recordAICost({
      ...tracking,
      model,
      inputTokens: 0,
      outputTokens: 0,
      responseTimeMs: Date.now() - startTime,
      success,
    }).catch(console.error)
  }
}

export function generateSceneImage(campaignId: string, sceneId: string, prompt: string): Promise<GeneratedImage> {
  return generateImage(prompt, { campaignId, requestType: 'scene_image_generation', sceneId })
}

// --- Campaign lobby hero banner image (generated once per campaign) -------
// Same API/cost-tracking shape as generateSceneImage above, but sourced
// from the campaign's own title/description/universe rather than a
// scene's narration, and framed as a wide establishing shot rather than a
// specific in-scene moment. Generated exactly once, at campaign creation
// (see lib/game/campaignHeroImage.ts) — never per-scene, never retried on
// a schedule, so this deliberately does NOT reuse imageGenQueue.ts's
// job-queue machinery (built for a recurring, latency-sensitive concern
// this one-shot cosmetic call isn't).

// The lobby sets the campaign's title over the left side of this image.
const HERO_COMPOSITION =
  'A landscape, seen from afar, with no people. The main landmark sits right of centre; the left third is dark and uncluttered.'

export interface CampaignHeroPromptInput {
  title: string
  description: string | null
  universe: string | null
}

/** Pure — no DB access, no AI call, safe to unit test directly. */
export function buildCampaignHeroPrompt(input: CampaignHeroPromptInput): string {
  const universeNote = input.universe ? `${input.universe}. ` : ''
  const descriptionNote = input.description ? truncateWithEllipsis(input.description.trim(), PROMPT_MAX_CHARS) : ''
  // No quotes around the title: some models paint quoted words into the image.
  const body = `${universeNote}${input.title}${descriptionNote ? `: ${descriptionNote}` : ''}`
  return `Wide cinematic establishing shot. ${body} ${HERO_COMPOSITION} ${IMAGE_STYLE_SUFFIX}`.trim()
}

export function generateHeroImage(campaignId: string, prompt: string): Promise<GeneratedImage> {
  return generateImage(prompt, { campaignId, requestType: 'campaign_hero_image' })
}

// --- Portraits (player characters and NPCs) --------------------------------

export interface PortraitPromptInput {
  /** Left out when painting from a reworded description. */
  name: string | null
  pronouns: string | null
  looks: string | null
  universe: string | null
}

// Pronouns are free text, and the provider's word filter reads them too: a
// joke there once got a harmless character refused. Only these tell a
// painter anything.
const PAINTABLE_PRONOUNS = /^(she|he|they)\b[\sa-z/,]*$/i

/** Whether the provider refused the picture itself, so that asking again the same way is pointless. */
export function pictureRefused(error: unknown): boolean {
  const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown }
  return status === 400 && /blocked|safety|moderation|content.?policy/i.test(String(message))
}

/** Pure. Shown small and round, so the face has to fill the frame. */
export function buildPortraitPrompt(input: PortraitPromptInput): string {
  const universe = input.universe ? ` from ${input.universe}` : ''
  const said = input.pronouns?.trim() ?? ''
  const pronouns = PAINTABLE_PRONOUNS.test(said) ? ` (${said})` : ''
  const looks = input.looks ? ` ${truncateWithEllipsis(input.looks.trim(), PROMPT_MAX_CHARS)}` : ''
  return (
    `Head-and-shoulders portrait of one character${universe}, face centred, plain dark background. ` +
    `${input.name ? `${input.name}${pronouns}.` : ''}${looks} Fully clothed. ${IMAGE_STYLE_SUFFIX}`
  )
}

export function generatePortraitImage(campaignId: string, prompt: string): Promise<GeneratedImage> {
  return generateImage(prompt, { campaignId, requestType: 'portrait' }, '1024x1024')
}
