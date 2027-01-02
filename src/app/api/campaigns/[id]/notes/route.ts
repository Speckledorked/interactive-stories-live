// src/app/api/campaigns/[id]/notes/route.ts

import { playerName } from '@/lib/playerName'
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyAuth } from '@/lib/auth';
import { notifyNoteShared } from '@/lib/notifications/noteShared';
import { broadcastNoteUpdate } from '@/lib/realtime/pusher-server';
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { isNoteVisibility, notesVisibleTo, notesVisibleToWithFilter } from '@/lib/notes/visibility'

// GET /api/campaigns/[id]/notes - Get notes for campaign
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await verifyAuth(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const visibility = searchParams.get('visibility');
    const entityType = searchParams.get('entityType'); // character, npc, faction, scene
    const entityId = searchParams.get('entityId');

    // Verify user is member of campaign
    const membership = await getCampaignMembership(user.userId, params.id);

    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 });
    }

    // PRIVATE stays scoped to the caller even when the client asks for
    // that visibility alone. GM notes are host-only, matching the
    // single-note route, export, and the live note broadcast.
    if (visibility && !isNoteVisibility(visibility)) {
      return NextResponse.json({ error: 'Invalid visibility' }, { status: 400 });
    }

    const isAdmin = isCampaignAdmin(membership.role);
    const where: any = {
      campaignId: params.id,
      ...(visibility && isNoteVisibility(visibility)
        ? notesVisibleToWithFilter(user.userId, visibility, isAdmin)
        : notesVisibleTo(user.userId, isAdmin)),
    };

    // Filter by entity type and ID
    if (entityType && entityId) {
      switch (entityType) {
        case 'character':
          where.characterId = entityId;
          break;
        case 'npc':
          where.npcId = entityId;
          break;
        case 'faction':
          where.factionId = entityId;
          break;
        case 'scene':
          where.sceneId = entityId;
          break;
      }
    }

    const notes = await prisma.playerNote.findMany({
      where,
      include: {
        author: {
          select: { id: true, name: true }
        },
        character: {
          select: { id: true, name: true }
        },
        npc: {
          select: { id: true, name: true }
        },
        faction: {
          select: { id: true, name: true }
        },
        scene: {
          select: { id: true }
        }
      },
      orderBy: { updatedAt: 'desc' },
    });

    return NextResponse.json({ notes });

  } catch (error) {
    console.error('Error fetching notes:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST /api/campaigns/[id]/notes - Create new note
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await verifyAuth(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { 
      title, 
      content, 
      visibility = 'PRIVATE',
      characterId,
      npcId,
      factionId,
      sceneId 
    } = body;

    // Validate required fields
    if (!title?.trim() || !content?.trim()) {
      return NextResponse.json({ error: 'Title and content are required' }, { status: 400 });
    }

    if (!['PRIVATE', 'GM', 'SHARED'].includes(visibility)) {
      return NextResponse.json({ error: 'Invalid visibility' }, { status: 400 });
    }

    // Verify user is member of campaign
    const membership = await getCampaignMembership(user.userId, params.id);

    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 });
    }

    // Validate entity references if provided
    if (characterId) {
      const character = await prisma.character.findFirst({
        where: { id: characterId, campaignId: params.id },
        select: { id: true }
      });
      if (!character) {
        return NextResponse.json({ error: 'Character not found' }, { status: 400 });
      }
    }

    if (npcId) {
      const npc = await prisma.nPC.findFirst({
        where: { id: npcId, campaignId: params.id },
        select: { id: true }
      });
      if (!npc) {
        return NextResponse.json({ error: 'NPC not found' }, { status: 400 });
      }
    }

    if (factionId) {
      const faction = await prisma.faction.findFirst({
        where: { id: factionId, campaignId: params.id },
        select: { id: true }
      });
      if (!faction) {
        return NextResponse.json({ error: 'Faction not found' }, { status: 400 });
      }
    }

    if (sceneId) {
      const scene = await prisma.scene.findFirst({
        where: { id: sceneId, campaignId: params.id },
        select: { id: true }
      });
      if (!scene) {
        return NextResponse.json({ error: 'Scene not found' }, { status: 400 });
      }
    }

    // Create note
    const note = await prisma.playerNote.create({
      data: {
        title: title.trim(),
        content: content.trim(),
        visibility,
        authorId: user.userId,
        campaignId: params.id,
        characterId: characterId || null,
        npcId: npcId || null,
        factionId: factionId || null,
        sceneId: sceneId || null,
      },
      include: {
        author: {
          select: { id: true, name: true }
        },
        character: {
          select: { id: true, name: true }
        },
        npc: {
          select: { id: true, name: true }
        },
        faction: {
          select: { id: true, name: true }
        },
        scene: {
          select: { id: true }
        }
      },
    });

    if (note.visibility === 'SHARED') {
      const authorLabel = playerName(note.author);
      notifyNoteShared(params.id, user.userId, authorLabel, note.title);
    }

    // Live-update everyone else's panel. triggerNoteUpdate drops anything
    // still PRIVATE, so this is safe to call unconditionally.
    broadcastNoteUpdate({
      id: note.id,
      title: note.title,
      content: note.content,
      visibility: note.visibility as 'PRIVATE' | 'GM' | 'SHARED',
      authorId: note.authorId,
      campaignId: params.id,
      action: 'created',
      author: {
        id: note.author.id,
        name: note.author.name ?? undefined,
      },
    });

    return NextResponse.json(note);

  } catch (error) {
    console.error('Error creating note:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
