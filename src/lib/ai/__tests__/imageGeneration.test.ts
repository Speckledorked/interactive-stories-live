// src/lib/ai/__tests__/imageGeneration.test.ts
// #96 — buildScenePrompt is pure and deterministic; generateSceneImage is
// the real API call + cost-tracking wrapper, mocked the same way
// embeddingService.test.ts mocks its OpenAI client.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockImagesGenerate = vi.fn()

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(function MockOpenAI() {
    return { images: { generate: mockImagesGenerate } }
  }),
}))

vi.mock('../cost-tracker', () => ({
  recordAICost: vi.fn().mockResolvedValue(undefined),
}))

import OpenAI from 'openai'
import sharp from 'sharp'
import { AI_MODELS } from '../models'
import { recordAICost } from '../cost-tracker'
import { buildScenePrompt, generateSceneImage, buildCampaignHeroPrompt, generateHeroImage } from '../imageGeneration'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('AI_GATEWAY_API_KEY', '')
  vi.stubEnv('OPENAI_API_KEY', 'openai-key')
  vi.stubEnv('AI_MODEL_IMAGE', '')
})
afterEach(() => vi.unstubAllEnvs())

describe('buildScenePrompt', () => {
  // framing and location are gone from these fixtures deliberately: both were
  // Scene columns with no writer anywhere (dropped 20260820140000), so the
  // tests that exercised "falls back to framing" and "Setting: note" were
  // asserting behaviour no production input could ever produce — tests
  // supplying the value production never does, which is the exact blind spot
  // the column-wiring check exists for.
  it('prefers the resolved narration over the intro text', () => {
    const prompt = buildScenePrompt({
      sceneIntroText: 'The party arrives at the gate.',
      sceneResolutionText: 'The gate splinters as the ram connects a third time.',
    })
    expect(prompt).toContain('The gate splinters as the ram connects a third time.')
    expect(prompt).not.toContain('The party arrives at the gate.')
  })

  it('falls back to the scene intro text when there is no resolution yet', () => {
    const prompt = buildScenePrompt({
      sceneIntroText: 'The party arrives at the gate.',
      sceneResolutionText: null,
    })
    expect(prompt).toContain('The party arrives at the gate.')
  })

  it('truncates an overlong narrative rather than sending an unbounded prompt', () => {
    const longNarrative = 'x'.repeat(2000)
    const prompt = buildScenePrompt({
      sceneIntroText: 'x',
      sceneResolutionText: longNarrative,
    })
    expect(prompt.length).toBeLessThan(2000)
    expect(prompt).toContain('…')
  })

  it('always appends the style suffix', () => {
    const prompt = buildScenePrompt({
      sceneIntroText: 'x',
      sceneResolutionText: 'Something happens.',
    })
    expect(prompt).toContain('Digital painting, atmospheric, cinematic lighting')
  })

  it('is deterministic for the same input', () => {
    const scene = { sceneIntroText: 'x', sceneResolutionText: 'Something happens.' }
    expect(buildScenePrompt(scene)).toBe(buildScenePrompt(scene))
  })
})

describe('generateSceneImage', () => {
  it('returns the original bytes when they cannot be compressed', async () => {
    const fakeBase64 = Buffer.from('fake-png-bytes').toString('base64')
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: fakeBase64 }] })

    const result = await generateSceneImage('camp1', 'scene1', 'a vivid illustration prompt')

    expect(result.contentType).toBe('image/png')
    expect(result.imageBuffer.toString()).toBe('fake-png-bytes')
    expect(mockImagesGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'a vivid illustration prompt', n: 1 })
    )
  })

  it('records a successful cost entry tagged with the scene', async () => {
    const fakeBase64 = Buffer.from('fake-png-bytes').toString('base64')
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: fakeBase64 }] })

    await generateSceneImage('camp1', 'scene1', 'prompt')

    expect(recordAICost).toHaveBeenCalledWith(
      expect.objectContaining({ campaignId: 'camp1', sceneId: 'scene1', requestType: 'scene_image_generation', success: true })
    )
  })

  it('throws and still records a failed cost entry when the API returns no image data', async () => {
    mockImagesGenerate.mockResolvedValue({ data: [{}] })

    await expect(generateSceneImage('camp1', 'scene1', 'prompt')).rejects.toThrow('no image data')
    expect(recordAICost).toHaveBeenCalledWith(expect.objectContaining({ success: false }))
  })

  it('propagates a thrown API error and still records a failed cost entry', async () => {
    mockImagesGenerate.mockRejectedValue(new Error('rate limited'))

    await expect(generateSceneImage('camp1', 'scene1', 'prompt')).rejects.toThrow('rate limited')
    expect(recordAICost).toHaveBeenCalledWith(expect.objectContaining({ success: false }))
  })
})

describe('provider choice', () => {
  it('uses the gateway, a wide size and no prompt training when a gateway key is set', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'gateway-key')
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: 'eA==' }] })

    await generateHeroImage('camp1', 'prompt')

    expect(OpenAI).toHaveBeenCalledWith({ apiKey: 'gateway-key', baseURL: 'https://ai-gateway.vercel.sh/v1' })
    expect(mockImagesGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'microsoft/mai-image-2.7-flash',
        size: '1536x864',
        providerOptions: { gateway: { disallowPromptTraining: true } },
      })
    )
  })

  it('stays on OpenAI without one, sending no gateway-only options', async () => {
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: 'eA==' }] })

    await generateHeroImage('camp1', 'prompt')

    expect(OpenAI).toHaveBeenCalledWith({ apiKey: 'openai-key', baseURL: 'https://api.openai.com/v1' })
    expect(mockImagesGenerate).toHaveBeenCalledWith({ model: 'gpt-image-1', prompt: 'prompt', n: 1, size: '1024x1024' })
  })

  it('stores a real image as webp', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'purple' } }).png().toBuffer()
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: png.toString('base64') }] })

    const result = await generateHeroImage('camp1', 'prompt')

    expect(result.contentType).toBe('image/webp')
    expect((await sharp(result.imageBuffer).metadata()).format).toBe('webp')
  })

  it('has a price for every image model it can pick', async () => {
    const { AI_PRICING } = await vi.importActual<typeof import('../cost-tracker')>('../cost-tracker')
    expect(AI_PRICING[AI_MODELS.IMAGE]).toBeDefined()
    vi.stubEnv('AI_GATEWAY_API_KEY', 'gateway-key')
    expect(AI_PRICING[AI_MODELS.IMAGE]).toBeDefined()
  })
})

describe('buildCampaignHeroPrompt', () => {
  it('includes universe, title, and description', () => {
    const prompt = buildCampaignHeroPrompt({ title: 'The Iron Vigil', description: 'A grim border war.', universe: 'Grimdark Fantasy' })
    expect(prompt).toContain('Grimdark Fantasy')
    expect(prompt).toContain('The Iron Vigil')
    expect(prompt).toContain('A grim border war.')
  })

  it('omits the description when null', () => {
    const prompt = buildCampaignHeroPrompt({ title: 'The Iron Vigil', description: null, universe: 'Grimdark Fantasy' })
    expect(prompt).not.toContain(': ')
  })

  it('omits the universe note when null', () => {
    const prompt = buildCampaignHeroPrompt({ title: 'The Iron Vigil', description: null, universe: null })
    expect(prompt).not.toContain('null')
  })

  it('is framed as a wide establishing shot, not an in-scene moment', () => {
    const prompt = buildCampaignHeroPrompt({ title: 'T', description: null, universe: null })
    expect(prompt).toMatch(/^Wide cinematic establishing shot\./)
  })

  it('always appends the style suffix', () => {
    const prompt = buildCampaignHeroPrompt({ title: 'T', description: null, universe: null })
    expect(prompt).toContain('Digital painting, atmospheric, cinematic lighting')
  })

  it('truncates an overlong description', () => {
    const prompt = buildCampaignHeroPrompt({ title: 'T', description: 'x'.repeat(2000), universe: null })
    expect(prompt.length).toBeLessThan(2000)
    expect(prompt).toContain('…')
  })
})

describe('generateHeroImage', () => {
  it('returns the original bytes when they cannot be compressed', async () => {
    const fakeBase64 = Buffer.from('fake-hero-bytes').toString('base64')
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: fakeBase64 }] })

    const result = await generateHeroImage('camp1', 'a wide establishing shot prompt')

    expect(result.contentType).toBe('image/png')
    expect(result.imageBuffer.toString()).toBe('fake-hero-bytes')
  })

  it('records a successful cost entry with no sceneId', async () => {
    const fakeBase64 = Buffer.from('fake-hero-bytes').toString('base64')
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: fakeBase64 }] })

    await generateHeroImage('camp1', 'prompt')

    expect(recordAICost).toHaveBeenCalledWith(
      expect.objectContaining({ campaignId: 'camp1', requestType: 'campaign_hero_image', success: true })
    )
    expect(recordAICost).toHaveBeenCalledWith(expect.not.objectContaining({ sceneId: expect.anything() }))
  })

  it('throws and still records a failed cost entry when the API returns no image data', async () => {
    mockImagesGenerate.mockResolvedValue({ data: [{}] })

    await expect(generateHeroImage('camp1', 'prompt')).rejects.toThrow('no image data')
    expect(recordAICost).toHaveBeenCalledWith(expect.objectContaining({ requestType: 'campaign_hero_image', success: false }))
  })
})
