// #201: a corrupted or hand-edited campaign export can plant a Move row
// whose `outcomes` isn't even an object (null, a string, an array...).
// resolution.ts's rolling path used to index straight into that value —
// this pins that importMoves sanitizes on the way in, so a bad row can
// never reach the DB in a shape that crashes dice mechanics later.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    campaign: { create: vi.fn(), findUnique: vi.fn() },
    move: { create: vi.fn() },
    message: { findMany: vi.fn() },
    playerNote: { findMany: vi.fn() },
  },
}));

vi.mock('@/lib/game/worldStateChanges', () => ({
  extractWorldStateChanges: vi.fn(),
}));

import { prisma } from '@/lib/prisma';
import { CampaignExporter } from '../campaign-exporter';

describe('CampaignExporter.importCampaign — moves', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.campaign.create).mockResolvedValue({ id: 'camp1' } as any);
  });

  const baseData = (moves: any[]) => ({
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    campaign: { title: 'Test', description: '', universe: 'Fantasy' },
    moves,
  });

  it.each([
    ['null', null],
    ['a string', 'not an object'],
    ['an array', ['strongHit', 'weakHit', 'miss']],
    ['a number', 42],
  ])('sanitizes outcomes that are %s instead of writing it straight through', async (_label, malformed) => {
    await CampaignExporter.importCampaign(
      baseData([{ name: 'Act Under Fire', trigger: 'When you...', description: 'd', rollType: 'roll+cool', outcomes: malformed, category: 'basic', isActive: true }]) as any,
      'user1'
    );

    expect(prisma.move.create).toHaveBeenCalledTimes(1);
    const written = vi.mocked(prisma.move.create).mock.calls[0][0].data as any;
    expect(written.outcomes).toEqual({});
  });

  it('drops non-string band values but keeps the valid ones', async () => {
    await CampaignExporter.importCampaign(
      baseData([{ name: 'Act Under Fire', trigger: 't', description: 'd', rollType: 'roll+cool', outcomes: { strongHit: 'Clean win.', weakHit: 42, miss: null }, category: 'basic', isActive: true }]) as any,
      'user1'
    );

    const written = vi.mocked(prisma.move.create).mock.calls[0][0].data as any;
    expect(written.outcomes).toEqual({ strongHit: 'Clean win.' });
  });

  it('passes a well-formed outcomes object through unchanged', async () => {
    const outcomes = { strongHit: 'a', weakHit: 'b', miss: 'c' };
    await CampaignExporter.importCampaign(
      baseData([{ name: 'Act Under Fire', trigger: 't', description: 'd', rollType: 'roll+cool', outcomes, category: 'basic', isActive: true }]) as any,
      'user1'
    );

    const written = vi.mocked(prisma.move.create).mock.calls[0][0].data as any;
    expect(written.outcomes).toEqual(outcomes);
  });
});

describe('CampaignExporter.exportCampaign — notes and whispers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.campaign.findUnique).mockResolvedValue({
      id: 'camp1',
      title: 'Test',
      memberships: [],
    } as any);
    vi.mocked(prisma.message.findMany).mockResolvedValue([]);
    vi.mocked(prisma.playerNote.findMany).mockResolvedValue([]);
  });

  const onlyChat = {
    includeCharacters: false,
    includeScenes: false,
    includeTimeline: false,
    includeMessages: true,
    includeNotes: true,
    includeNPCs: false,
    includeFactions: false,
    includeClocks: false,
    includeMoves: false,
    includeWorldMeta: false,
  };

  it('exports only the caller\'s private notes and shared notes for a non-host', async () => {
    await CampaignExporter.exportCampaign('camp1', 'player1', false, onlyChat);

    expect(prisma.playerNote.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        campaignId: 'camp1',
        OR: [
          { authorId: 'player1', visibility: 'PRIVATE' },
          { visibility: 'SHARED' },
        ],
      },
    }));
  });

  it('excludes GM notes from a non-host export', async () => {
    await CampaignExporter.exportCampaign('camp1', 'player1', false, onlyChat);
    const where = vi.mocked(prisma.playerNote.findMany).mock.calls[0]?.[0]?.where as { OR: Array<{ visibility: string }> };
    expect(where.OR.some((clause) => clause.visibility === 'GM')).toBe(false);
  });

  it('includes GM notes when the host exports', async () => {
    await CampaignExporter.exportCampaign('camp1', 'host1', true, onlyChat);
    const where = vi.mocked(prisma.playerNote.findMany).mock.calls[0]?.[0]?.where as { OR: Array<{ visibility: string }> };
    expect(where.OR).toContainEqual({ visibility: 'GM' });
  });

  it('exports only whispers the caller sent or received', async () => {
    await CampaignExporter.exportCampaign('camp1', 'player1', false, onlyChat);

    expect(prisma.message.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        campaignId: 'camp1',
        OR: [
          { targetUserId: null },
          { targetUserId: 'player1' },
          { authorId: 'player1' },
        ],
      },
    }));
  });
});
