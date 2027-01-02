/**
 * Phase 18.6: Campaign Export/Import Service
 *
 * Allows players to export campaigns, characters, and scene data
 * Supports JSON format for full data export
 */

import { playStyleFor } from '@/lib/game/playStyles'
import { prisma } from '@/lib/prisma'
import { isUniqueConstraintViolation } from '@/lib/game/worldUpdaters/uniqueConstraintGuard';
import { extractWorldStateChanges } from '@/lib/game/worldStateChanges';
import { sanitizeMoveOutcomes } from '@/lib/game/resolution';
import { notesVisibleTo } from '@/lib/notes/visibility';
import { messagesVisibleTo } from '@/lib/messages/visibility';

export interface ExportOptions {
  includeCharacters?: boolean;
  includeScenes?: boolean;
  includeTimeline?: boolean;
  includeMessages?: boolean;
  includeNotes?: boolean;
  includeNPCs?: boolean;
  includeFactions?: boolean;
  includeClocks?: boolean;
  includeMoves?: boolean;
  includeWorldMeta?: boolean;
}

export interface CampaignExportData {
  version: string; // Export format version
  exportedAt: string;
  campaign: any;
  characters?: any[];
  scenes?: any[];
  timeline?: any[];
  messages?: any[];
  notes?: any[];
  npcs?: any[];
  factions?: any[];
  clocks?: any[];
  moves?: any[];
  worldMeta?: any;
}

export class CampaignExporter {
  /**
   * Export full campaign data
   */
  static async exportCampaign(
    campaignId: string,
    viewerUserId: string,
    viewerIsAdmin: boolean,
    options: ExportOptions = {}
  ): Promise<CampaignExportData> {
    // Default to exporting everything
    const opts = {
      includeCharacters: true,
      includeScenes: true,
      includeTimeline: true,
      includeMessages: true,
      includeNotes: true,
      includeNPCs: true,
      includeFactions: true,
      includeClocks: true,
      includeMoves: true,
      includeWorldMeta: true,
      ...options,
    };

    // Fetch campaign
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      include: {
        memberships: {
          include: {
            user: {
              select: { id: true, name: true },
            },
          },
        },
      },
    });

    if (!campaign) {
      throw new Error('Campaign not found');
    }

    const exportData: CampaignExportData = {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      campaign: this.sanitizeCampaign(campaign),
    };

    // Fetch related data based on options
    if (opts.includeCharacters) {
      exportData.characters = await this.exportCharacters(campaignId);
    }

    if (opts.includeScenes) {
      exportData.scenes = await this.exportScenes(campaignId);
    }

    if (opts.includeTimeline) {
      exportData.timeline = await this.exportTimeline(campaignId);
    }

    if (opts.includeMessages) {
      exportData.messages = await this.exportMessages(campaignId, viewerUserId);
    }

    if (opts.includeNotes) {
      exportData.notes = await this.exportNotes(campaignId, viewerUserId, viewerIsAdmin);
    }

    if (opts.includeNPCs) {
      exportData.npcs = await this.exportNPCs(campaignId);
    }

    if (opts.includeFactions) {
      exportData.factions = await this.exportFactions(campaignId);
    }

    if (opts.includeClocks) {
      exportData.clocks = await this.exportClocks(campaignId);
    }

    if (opts.includeMoves) {
      exportData.moves = await this.exportMoves(campaignId);
    }

    if (opts.includeWorldMeta) {
      exportData.worldMeta = await this.exportWorldMeta(campaignId);
    }

    return exportData;
  }

  /**
   * Export character data
   */
  static async exportCharacter(characterId: string) {
    const character = await prisma.character.findUnique({
      where: { id: characterId },
      include: {
        playerActions: {
          orderBy: { createdAt: 'asc' },
        },
        diceRolls: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    return character;
  }

  // Private helper methods

  private static sanitizeCampaign(campaign: any) {
    // Remove sensitive data if needed
    return campaign;
  }

  private static async exportCharacters(campaignId: string) {
    return await prisma.character.findMany({
      where: { campaignId },
      include: {
        user: {
          select: { id: true, name: true },
        },
      },
    });
  }

  private static async exportScenes(campaignId: string) {
    const scenes = await prisma.scene.findMany({
      where: { campaignId },
      include: {
        playerActions: {
          include: {
            character: {
              select: { name: true },
            },
          },
        },
      },
      orderBy: { sceneNumber: 'asc' },
    });

    // Surface what actually CHANGED in each scene as a named field rather
    // than leaving it buried in the untyped `consequences` blob. An export
    // is something a person reads; "here is what this scene changed about
    // the world" is the most useful thing in that record and it was the
    // least reachable. Extracted through the shared reader (#61) so the
    // export and the story page agree on the shape instead of each
    // reaching into the Json by hand.
    return scenes.map(scene => ({
      ...scene,
      worldStateChanges: extractWorldStateChanges(scene.consequences),
    }));
  }

  private static async exportTimeline(campaignId: string) {
    return await prisma.timelineEvent.findMany({
      where: { campaignId },
      orderBy: { turnNumber: 'asc' },
    });
  }

  private static async exportMessages(campaignId: string, viewerUserId: string) {
    return await prisma.message.findMany({
      where: { campaignId, ...messagesVisibleTo(viewerUserId) },
      include: {
        author: {
          select: { name: true },
        },
        character: {
          select: { name: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  private static async exportNotes(campaignId: string, viewerUserId: string, viewerIsAdmin: boolean) {
    return await prisma.playerNote.findMany({
      where: { campaignId, ...notesVisibleTo(viewerUserId, viewerIsAdmin) },
      include: {
        author: {
          select: { name: true },
        },
        character: {
          select: { name: true },
        },
        npc: {
          select: { name: true },
        },
        faction: {
          select: { name: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  private static async exportNPCs(campaignId: string) {
    return await prisma.nPC.findMany({
      where: { campaignId },
      orderBy: { importance: 'desc' },
    });
  }

  private static async exportFactions(campaignId: string) {
    return await prisma.faction.findMany({
      where: { campaignId },
      orderBy: { influence: 'desc' },
    });
  }

  private static async exportClocks(campaignId: string) {
    return await prisma.clock.findMany({
      where: { campaignId },
      orderBy: { createdAt: 'asc' },
    });
  }

  private static async exportMoves(campaignId: string) {
    return await prisma.move.findMany({
      where: { campaignId },
      orderBy: { category: 'asc' },
    });
  }

  private static async exportWorldMeta(campaignId: string) {
    return await prisma.worldMeta.findUnique({
      where: { campaignId },
    });
  }

  /**
   * Import campaign from export data
   */
  static async importCampaign(data: CampaignExportData, userId: string, newTitle?: string) {
    // Validate export version
    if (!data.version || data.version !== '1.0.0') {
      throw new Error('Unsupported export format version');
    }

    // Create new campaign with imported data
    const campaignData = data.campaign;
    const newCampaign = await prisma.campaign.create({
      data: {
        title: newTitle || `${campaignData.title} (Imported)`,
        description: campaignData.description,
        universe: campaignData.universe,
        aiSystemPrompt: campaignData.aiSystemPrompt,
        initialWorldSeed: campaignData.initialWorldSeed,
        playStyle: playStyleFor(campaignData.playStyle).key,
        isActive: true,
        memberships: {
          create: {
            userId,
            role: 'ADMIN',
          },
        },
      },
    });

    // Import related data (optional, can be selective)
    if (data.npcs) {
      await this.importNPCs(newCampaign.id, data.npcs);
    }

    if (data.factions) {
      await this.importFactions(newCampaign.id, data.factions);
    }

    if (data.moves) {
      await this.importMoves(newCampaign.id, data.moves);
    }

    if (data.worldMeta) {
      await this.importWorldMeta(newCampaign.id, data.worldMeta);
    }

    // Note: Characters, scenes, and sessions are NOT imported
    // as they're tied to specific users and play sessions

    return newCampaign;
  }

  private static async importNPCs(campaignId: string, npcs: any[]) {
    // #405: location lives in TWO columns — currentLocation (free text) and
    // locationId (the real FK) — and this wrote only the string. A nullable
    // FK plus a name-based fallback at every reader means a writer that
    // forgets it produces no error at any layer: the system silently
    // degrades to the pre-FK behaviour, and three roll modifiers (weather,
    // contested, location condition) quietly drop to neutral for that
    // entity. Resolved against the real Location rows here, the same way
    // characterCreation.ts does.
    const locations = await prisma.location.findMany({
      where: { campaignId },
      select: { id: true, name: true },
    })
    const locationIdByName = new Map(locations.map((l) => [l.name.trim().toLowerCase(), l.id]))

    for (const npc of npcs) {
      const locationId = npc.currentLocation
        ? locationIdByName.get(String(npc.currentLocation).trim().toLowerCase()) ?? null
        : null
      if (npc.currentLocation && !locationId) {
        console.warn(`  ❓ imported NPC "${npc.name}": location "${npc.currentLocation}" matched no Location row — FK left null`)
      }

      // #400: an export can legitimately contain two entities whose names
      // differ only in case, and Phase 1b's constraint is
      // case-INSENSITIVE — so an import that used to succeed now throws
      // P2002 partway through and leaves a half-imported campaign. Skip
      // the duplicate and keep going: a partial import is worse than a
      // slightly smaller one.
      try {
      await prisma.nPC.create({
        data: {
          campaignId,
          name: npc.name,
          pronouns: npc.pronouns,
          description: npc.description,
          currentLocation: npc.currentLocation,
          locationId,
          goals: npc.goals,
          voice: npc.voice ?? null,
          relationship: npc.relationship,
          isAlive: npc.isAlive,
          importance: npc.importance,
          gmNotes: npc.gmNotes,
          threat: npc.threat,
          impulses: npc.impulses,
          moves: npc.moves,
        },
      });
      } catch (error) {
        if (!isUniqueConstraintViolation(error)) throw error
        console.warn(`  ⚠️ imported NPC "${npc.name}" collides with one already in this campaign — skipped`)
      }
    }
  }

  private static async importFactions(campaignId: string, factions: any[]) {
    for (const faction of factions) {
      // #400: same reasoning as importNPCs above.
      try {
      await prisma.faction.create({
        data: {
          campaignId,
          name: faction.name,
          description: faction.description,
          goals: faction.goals,
          resources: faction.resources,
          influence: faction.influence,
          currentPlan: faction.currentPlan,
          threatLevel: faction.threatLevel,
          // #373: ties are edges keyed by faction id, and an import mints
          // NEW ids — carrying the old map across would have written
          // relationships pointing at factions from the source campaign.
          // (It did: the export wrote them verbatim.) The first
          // relationshipTick after import recomputes them from goals and
          // stability, which is where they came from in the first place.
          gmNotes: faction.gmNotes,
        },
      });
      } catch (error) {
        if (!isUniqueConstraintViolation(error)) throw error
        console.warn(`  ⚠️ imported faction "${faction.name}" collides with one already in this campaign — skipped`)
      }
    }
  }

  private static async importMoves(campaignId: string, moves: any[]) {
    for (const move of moves) {
      await prisma.move.create({
        data: {
          campaignId,
          // Preserved so an imported campaign's flavor stays wired into
          // live resolution (resolution.ts looks these rows up by
          // baseMoveKey) — omitted entirely on older exports predating this
          // field, which just import as flavor-only, same as before.
          baseMoveKey: move.baseMoveKey ?? null,
          name: move.name,
          trigger: move.trigger,
          description: move.description,
          rollType: move.rollType,
          // #201: outcomes comes straight from an untrusted export file — a
          // corrupted or hand-edited export can plant a shape that isn't
          // even an object, which resolution.ts's rolling path would then
          // throw on. Sanitize on the way in so a bad row degrades to "no
          // flavor for that band" rather than crashing dice mechanics for
          // a whole exchange the first time this move comes up.
          outcomes: sanitizeMoveOutcomes(move.outcomes),
          category: move.category,
          isActive: move.isActive,
        },
      });
    }
  }

  private static async importWorldMeta(campaignId: string, worldMeta: any) {
    await prisma.worldMeta.create({
      data: {
        campaignId,
        currentTurnNumber: 1, // Reset to 1 for new campaign
        currentInGameDate: worldMeta.currentInGameDate,
        lastRealTimeTickAt: new Date(), // the clock starts now
        currentLocation: worldMeta.currentLocation,
        otherMeta: worldMeta.otherMeta,
        gmNotes: worldMeta.gmNotes,
      },
    });
  }
}
