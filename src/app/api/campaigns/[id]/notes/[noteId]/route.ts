// src/app/api/campaigns/[id]/notes/[noteId]/route.ts

import { playerName } from '@/lib/playerName'
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyAuth } from '@/lib/auth';
import { notifyNoteShared } from '@/lib/notifications/noteShared';
import { broadcastNoteUpdate } from '@/lib/realtime/pusher-server';
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { isCampaignAdmin } from '@/lib/api/visibility'
import { notesVisibleTo } from '@/lib/notes/visibility'

// GET /api/campaigns/[id]/notes/[noteId] - Get specific note
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string; noteId: string } }
) {
  try {
    const user = await verifyAuth(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Verify user is member of campaign
    const membership = await getCampaignMembership(user.userId, params.id);

    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 });
    }

    const note = await prisma.playerNote.findFirst({
      where: {
        id: params.noteId,
        campaignId: params.id,
        ...notesVisibleTo(user.userId, isCampaignAdmin(membership.role)),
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

    if (!note) {
      return NextResponse.json({ error: 'Note not found' }, { status: 404 });
    }

    return NextResponse.json(note);

  } catch (error) {
    console.error('Error fetching note:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT /api/campaigns/[id]/notes/[noteId] - Update note
export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string; noteId: string } }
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
      visibility,
      characterId,
      npcId,
      factionId,
      sceneId 
    } = body;

    // Verify user is member of campaign and owns the note
    const existingNote = await prisma.playerNote.findFirst({
      where: {
        id: params.noteId,
        campaignId: params.id,
        authorId: user.userId, // Only author can edit
      },
    });

    if (!existingNote) {
      return NextResponse.json({ error: 'Note not found or not owned by user' }, { status: 404 });
    }

    // Validate fields if provided
    if (title && !title.trim()) {
      return NextResponse.json({ error: 'Title cannot be empty' }, { status: 400 });
    }

    if (content && !content.trim()) {
      return NextResponse.json({ error: 'Content cannot be empty' }, { status: 400 });
    }

    if (visibility && !['PRIVATE', 'GM', 'SHARED'].includes(visibility)) {
      return NextResponse.json({ error: 'Invalid visibility' }, { status: 400 });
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

    // Update note
    const updateData: any = {};
    if (title !== undefined) updateData.title = title.trim();
    if (content !== undefined) updateData.content = content.trim();
    if (visibility !== undefined) updateData.visibility = visibility;
    if (characterId !== undefined) updateData.characterId = characterId;
    if (npcId !== undefined) updateData.npcId = npcId;
    if (factionId !== undefined) updateData.factionId = factionId;
    if (sceneId !== undefined) updateData.sceneId = sceneId;

    const updatedNote = await prisma.playerNote.update({
      where: { id: params.noteId },
      data: updateData,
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

    // Only fire when visibility just BECAME shared — editing an
    // already-shared note's content shouldn't re-notify everyone.
    if (visibility === 'SHARED' && existingNote.visibility !== 'SHARED') {
      const authorLabel = playerName(updatedNote.author);
      notifyNoteShared(params.id, user.userId, authorLabel, updatedNote.title);
    }

    // A note going private is a RETRACTION, and it has to be announced or
    // every other player's panel keeps rendering something they no longer
    // have access to. Broadcast it under its old visibility — that's what
    // gets it past triggerNoteUpdate's guard — with the content stripped,
    // since the point is to take it back rather than send it one last time.
    const wentPrivate =
      existingNote.visibility !== 'PRIVATE' && updatedNote.visibility === 'PRIVATE';
    // SHARED -> GM takes the note off every player's panel. The campaign
    // channel only carries SHARED notes now, so the retraction has to go
    // out under SHARED; the GM body then goes only to hosts.
    const leftShared =
      existingNote.visibility === 'SHARED' && updatedNote.visibility !== 'SHARED';

    if (leftShared) {
      broadcastNoteUpdate({
        id: updatedNote.id,
        title: '',
        content: '',
        visibility: 'SHARED',
        authorId: updatedNote.authorId,
        campaignId: params.id,
        action: 'deleted',
        author: {
          id: updatedNote.author.id,
          name: updatedNote.author.name ?? undefined,
        },
      });
    }

    if (!(leftShared && updatedNote.visibility === 'PRIVATE')) {
      broadcastNoteUpdate({
        id: updatedNote.id,
        title: wentPrivate ? '' : updatedNote.title,
        content: wentPrivate ? '' : updatedNote.content,
        visibility: (wentPrivate ? existingNote.visibility : updatedNote.visibility) as
          'PRIVATE' | 'GM' | 'SHARED',
        authorId: updatedNote.authorId,
        campaignId: params.id,
        action: wentPrivate ? 'deleted' : 'updated',
        author: {
          id: updatedNote.author.id,
          name: updatedNote.author.name ?? undefined,
        },
      });
    }

    return NextResponse.json(updatedNote);

  } catch (error) {
    console.error('Error updating note:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE /api/campaigns/[id]/notes/[noteId] - Delete note
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string; noteId: string } }
) {
  try {
    const user = await verifyAuth(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Verify user is member of campaign and owns the note
    const existingNote = await prisma.playerNote.findFirst({
      where: {
        id: params.noteId,
        campaignId: params.id,
        authorId: user.userId, // Only author can delete
      },
    });

    if (!existingNote) {
      return NextResponse.json({ error: 'Note not found or not owned by user' }, { status: 404 });
    }

    await prisma.playerNote.delete({
      where: { id: params.noteId },
    });

    // Same retraction as SHARED -> PRIVATE above: title and content are
    // omitted because the event exists to remove the note from other
    // panels, not to deliver it once more on the way out.
    broadcastNoteUpdate({
      id: existingNote.id,
      title: '',
      content: '',
      visibility: existingNote.visibility as 'PRIVATE' | 'GM' | 'SHARED',
      authorId: existingNote.authorId,
      campaignId: params.id,
      action: 'deleted',
      author: { id: existingNote.authorId },
    });

    return NextResponse.json({ message: 'Note deleted successfully' });

  } catch (error) {
    console.error('Error deleting note:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
