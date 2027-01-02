import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { handleRouteError } from '@/lib/api/errors';

// GET /api/campaigns/[id]/members - List all members
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await requireAuth(request);
    const campaignId = params.id;

    // Check if user has access to this campaign
    const membership = await getCampaignMembership(user.userId, campaignId);

    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this campaign' }, { status: 403 });
    }

    // Get all members with their details
    const memberships = await prisma.campaignMembership.findMany({
      where: { campaignId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            createdAt: true,
          },
        },
      },
      orderBy: [
        { role: 'asc' }, // ADMIN first
        { joinedAt: 'asc' },
      ],
    });

    const characters = await prisma.character.findMany({
      where: { campaignId },
      select: { userId: true, name: true },
      orderBy: [{ isAlive: 'desc' }, { createdAt: 'desc' }],
    });

    // Combine memberships with character counts
    const members = memberships.map((membership) => ({
      ...membership,
      // Tells apart players who have not picked a display name.
      characterName: characters.find((c) => c.userId === membership.userId)?.name ?? null,
      _count: {
        characters: characters.filter((c) => c.userId === membership.userId).length,
      },
    }));

    return NextResponse.json({ members });
  } catch (error) {
    return handleRouteError(error, 'Error fetching members', 'Failed to fetch members');
  }
}
