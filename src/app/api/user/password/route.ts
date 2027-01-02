// src/app/api/user/password/route.ts
// Change user password
// POST /api/user/password

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, revokeAllSessions, createAccessToken, setSessionCookies } from '@/lib/auth'
import { mintRefreshToken } from '@/lib/refreshToken'
import { ErrorResponse } from '@/types/api'
import { hashPassword, verifyPassword } from '@/lib/password'
import { handleRouteError } from '@/lib/api/errors'

export async function POST(request: NextRequest) {
  try {
    const tokenUser = await requireAuth(request)
    const body = await request.json()

    const { currentPassword, newPassword } = body

    if (!currentPassword || !newPassword) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Current password and new password are required' },
        { status: 400 }
      )
    }

    // Validate new password strength
    if (newPassword.length < 8) {
      return NextResponse.json<ErrorResponse>(
        { error: 'New password must be at least 8 characters long' },
        { status: 400 }
      )
    }

    // Get user with password
    const user = await prisma.user.findUnique({
      where: { id: tokenUser.userId },
      select: {
        id: true,
        password: true
      }
    })

    if (!user) {
      return NextResponse.json<ErrorResponse>(
        { error: 'User not found' },
        { status: 404 }
      )
    }

    if (!user.password) {
      return NextResponse.json<ErrorResponse>(
        { error: 'No password set for this account' },
        { status: 400 }
      )
    }

    // Verify current password
    const isValid = await verifyPassword(currentPassword, user.password)
    if (!isValid) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Current password is incorrect' },
        { status: 401 }
      )
    }

    // Hash new password
    const hashedPassword = await hashPassword(newPassword)

    // Update password
    await prisma.user.update({
      where: { id: tokenUser.userId },
      data: {
        password: hashedPassword
      }
    })

    // Other browsers lose their sessions. This browser gets a fresh pair
    // of cookies minted at the new tokenVersion, so the person who just
    // changed the password stays signed in here.
    const tokenVersion = await revokeAllSessions(tokenUser.userId)
    const accessToken = createAccessToken({
      userId: tokenUser.userId,
      email: tokenUser.email,
      tokenVersion,
    })
    const refresh = await mintRefreshToken(tokenUser.userId)

    const response = NextResponse.json({
      success: true,
      message: 'Password updated successfully'
    })
    return setSessionCookies(response, accessToken, refresh.token)
  } catch (error) {
    return handleRouteError(error, 'Change password error', 'Internal server error')
  }
}
