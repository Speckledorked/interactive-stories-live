// src/lib/notifications/notification-service.ts

import { getCampaignMembership } from '@/lib/db/campaignAccess'
import { prisma } from '@/lib/prisma';
import { NotificationType, NotificationPriority, type Prisma } from '@prisma/client';
import {
  STATUS_AFTER, VIEW_STATUSES, typesOfKind,
  type NotificationAction, type NotificationKind, type NotificationView,
} from './views';
import { sendEmail } from './email-service';
import { sendPushToUser } from './push-service';
import { sendNativePushToUser } from './device-push';

interface CreateNotificationParams {
  type: NotificationType;
  title: string;
  message: string;
  userId: string;
  campaignId?: string;
  sceneId?: string;
  priority?: NotificationPriority;
  actionUrl?: string;
  metadata?: any;
  triggerSound?: string;
  expiresAt?: Date;
}

export interface NotificationFilter {
  view: NotificationView;
  kind?: NotificationKind;
  /** Only things that arrived at or before this moment. */
  until?: Date;
}

interface NotificationPreferences {
  emailEnabled: boolean;
  pushEnabled: boolean;
  soundEnabled: boolean;
  quietHours?: {
    enabled: boolean;
    start: string;
    end: string;
    timezone: string;
  };
}

export class NotificationService {
  
  // Create and send notification
  static async createNotification(params: CreateNotificationParams) {
    const {
      type,
      title,
      message,
      userId,
      campaignId,
      sceneId,
      priority = 'NORMAL',
      actionUrl,
      metadata,
      triggerSound,
      expiresAt
    } = params;

    // News of a world is for whoever is still in it. What a character owes or
    // leads outlasts their player, and would go on writing to them.
    if (type === 'WORLD_EVENT' && campaignId && !(await getCampaignMembership(userId, campaignId))) return null;

    // Get user preferences
    const preferences = await this.getUserPreferences(userId);
    
    // Check quiet hours
    if (this.isQuietHours(preferences.quietHours)) {
      // During quiet hours, only send URGENT notifications
      if (priority !== 'URGENT') {
        return this.createSilentNotification(params);
      }
    }

    // Create notification in database
    const notification = await prisma.notification.create({
      data: {
        type,
        title,
        message,
        priority,
        userId,
        campaignId,
        sceneId,
        actionUrl,
        metadata,
        expiresAt,
      },
      include: {
        user: {
          select: { email: true, name: true }
        },
        campaign: {
          select: { title: true }
        }
      }
    });

    // All four delivery channels. Sound isn't dispatched from here: it's a
    // client-side reaction to the realtime event below (the browser is the
    // only place that can make a noise), so it rides along with the in-app
    // notification rather than costing a second message.
    await Promise.all([
      this.sendEmailNotification(notification, preferences),
      this.sendPushNotification(notification, preferences),
      this.sendRealtimeNotification(notification)
    ]);

    return notification;
  }

  // Create notification without sending (for quiet hours)
  private static async createSilentNotification(params: CreateNotificationParams) {
    return await prisma.notification.create({
      data: {
        type: params.type,
        title: params.title,
        message: params.message,
        priority: params.priority || 'NORMAL',
        userId: params.userId,
        campaignId: params.campaignId,
        sceneId: params.sceneId,
        actionUrl: params.actionUrl,
        metadata: params.metadata,
        expiresAt: params.expiresAt,
      }
    });
  }

  // Get user notification preferences
  private static async getUserPreferences(userId: string): Promise<NotificationPreferences> {
    const settings = await prisma.userNotificationSettings.findUnique({
      where: { userId }
    });

    if (!settings) {
      // Create default settings
      await prisma.userNotificationSettings.create({
        data: { userId }
      });
      
      return {
        emailEnabled: true,
        pushEnabled: true,
        soundEnabled: true,
      };
    }

    return {
      emailEnabled: settings.emailEnabled,
      pushEnabled: settings.pushEnabled,
      soundEnabled: settings.soundEnabled,
      quietHours: settings.quietHoursEnabled ? {
        enabled: true,
        start: settings.quietHoursStart || '22:00',
        end: settings.quietHoursEnd || '08:00',
        timezone: settings.timezone || 'UTC'
      } : undefined
    };
  }

  // Check if current time is in quiet hours
  private static isQuietHours(quietHours?: NotificationPreferences['quietHours']): boolean {
    if (!quietHours?.enabled) return false;

    const now = new Date();
    const currentTime = now.toLocaleTimeString('en-US', { 
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      timeZone: quietHours.timezone
    });

    const start = quietHours.start;
    const end = quietHours.end;

    // Handle overnight quiet hours (e.g., 22:00 to 08:00)
    if (start > end) {
      return currentTime >= start || currentTime <= end;
    }
    
    return currentTime >= start && currentTime <= end;
  }

  // Send email notification
  private static async sendEmailNotification(notification: any, preferences: NotificationPreferences) {
    if (!preferences.emailEnabled) return;

    const settings = await prisma.userNotificationSettings.findUnique({
      where: { userId: notification.userId }
    });

    if (!settings) return;

    // Check type-specific email preferences
    const emailAllowed = this.isEmailAllowedForType(notification.type, settings);
    if (!emailAllowed) return;

    try {
      await sendEmail({
        to: notification.user.email,
        subject: notification.title,
        html: this.buildEmailContent(notification),
        notificationId: notification.id
      });

      await prisma.notification.update({
        where: { id: notification.id },
        data: { emailSent: true }
      });
    } catch (error) {
      console.error('Failed to send email notification:', error);
    }
  }

  // Check if email is allowed for notification type
  private static isEmailAllowedForType(type: NotificationType, settings: any): boolean {
    switch (type) {
      case 'TURN_REMINDER':
        return settings.emailTurnReminders;
      case 'SCENE_CHANGE':
        return settings.emailSceneChanges;
      case 'MENTION':
        return settings.emailMentions;
      case 'WHISPER_RECEIVED':
        return settings.emailWhispers;
      case 'CAMPAIGN_INVITE':
        return settings.emailCampaignInvites;
      case 'WORLD_EVENT':
        return settings.emailWorldEvents;
      default:
        return true;
    }
  }

  /**
   * Push, over both channels a user may have registered.
   *
   * Web Push via VAPID (push-service.ts) reaches browsers; native push via
   * FCM (device-push.ts) reaches the app. Both, because one person can
   * have a laptop browser and a phone, and each is independently a no-op
   * when its own credentials are absent — a supported state, not an error.
   *
   * One preference gates both. Someone who turned push off meant off, and
   * would not expect a second channel to keep notifying them.
   */
  private static async sendPushNotification(notification: any, preferences: NotificationPreferences) {
    if (!preferences.pushEnabled) return;

    try {
      const payload = {
        title: notification.title,
        message: notification.message,
        actionUrl: notification.actionUrl,
        notificationId: notification.id,
      };

      // In parallel, and with allSettled rather than all: one channel
      // throwing must not cost the other its delivery, nor lose the
      // pushSent write below for a send that did succeed.
      const results = await Promise.allSettled([
        sendPushToUser(notification.userId, payload),
        sendNativePushToUser(notification.userId, payload),
      ]);

      for (const result of results) {
        if (result.status === 'rejected') {
          console.error('Failed to send push notification:', result.reason);
        }
      }

      const delivered = results.reduce(
        (total, result) => total + (result.status === 'fulfilled' ? result.value : 0),
        0
      );

      // Only claim it was sent if a push service actually accepted it.
      if (delivered > 0) {
        await prisma.notification.update({
          where: { id: notification.id },
          data: { pushSent: true }
        });
      }
    } catch (error) {
      console.error('Failed to send push notification:', error);
    }
  }

  // Send real-time notification
  private static async sendRealtimeNotification(notification: any) {
    const { triggerNotificationUpdate } = await import('../realtime/pusher-server');
    
    try {
      await triggerNotificationUpdate(notification.userId, {
        id: notification.id,
        type: notification.type,
        title: notification.title,
        message: notification.message,
        priority: notification.priority,
        // Without a status neither the badge nor the panel counts it.
        status: notification.status,
        actionUrl: notification.actionUrl,
        createdAt: notification.createdAt,
        campaign: notification.campaign && { id: notification.campaignId, title: notification.campaign.title },
      });
    } catch (error) {
      console.error('Failed to send realtime notification:', error);
    }
  }

  // Build email content
  private static buildEmailContent(notification: any): string {
    const campaignName = notification.campaign?.title || 'Your Campaign';
    
    return `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #2563eb;">${notification.title}</h2>
        <p style="font-size: 16px; line-height: 1.6;">${notification.message}</p>
        
        ${notification.campaign ? `<p><strong>Campaign:</strong> ${campaignName}</p>` : ''}
        
        ${notification.actionUrl ? `
          <div style="margin: 20px 0;">
            <a href="${notification.actionUrl}" 
               style="background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;">
              View in Game
            </a>
          </div>
        ` : ''}
        
        <hr style="margin: 20px 0; border: none; border-top: 1px solid #e5e7eb;">
        <p style="font-size: 12px; color: #6b7280;">
          This notification was sent from your MythOS application.
          <a href="/settings/notifications">Update notification preferences</a>
        </p>
      </div>
    `;
  }

  /** The rows a filter covers. Always scoped to the one person. */
  private static whereFor(userId: string, filter: NotificationFilter): Prisma.NotificationWhereInput {
    return {
      userId,
      status: { in: VIEW_STATUSES[filter.view] },
      ...(filter.kind ? { type: { in: typesOfKind(filter.kind) } } : {}),
      ...(filter.until ? { createdAt: { lte: filter.until } } : {}),
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    };
  }

  static async list(userId: string, filter: NotificationFilter, take: number, after?: string) {
    return prisma.notification.findMany({
      where: this.whereFor(userId, filter),
      select: {
        id: true, type: true, title: true, message: true, status: true,
        priority: true, actionUrl: true, createdAt: true,
        campaign: { select: { id: true, title: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
  }

  /** Mark, archive, restore or delete. Returns how many rows it touched. */
  static async apply(
    userId: string,
    action: NotificationAction,
    target: { ids: string[] } | NotificationFilter
  ): Promise<number> {
    const where = 'ids' in target ? { userId, id: { in: target.ids } } : this.whereFor(userId, target);
    if (action === 'delete') return (await prisma.notification.deleteMany({ where })).count;

    const now = new Date();
    const changed = await prisma.notification.updateMany({
      where,
      data: {
        status: STATUS_AFTER[action],
        // Archiving leaves it alone. Restoring counts as reading it now, so
        // clean-up starts its count from here.
        readAt: action === 'archive' ? undefined : action === 'unread' ? null : now,
        dismissedAt: action === 'archive' ? now : null,
      },
    });
    return changed.count;
  }

  static async broadcastUnread(userId: string, unread: number) {
    try {
      const { triggerNotificationCount } = await import('../realtime/pusher-server');
      await triggerNotificationCount(userId, unread);
    } catch (error) {
      console.error('Failed to send unread count:', error);
    }
  }

  // Clean up expired notifications
  static async cleanupExpiredNotifications() {
    return await prisma.notification.deleteMany({
      where: {
        expiresAt: {
          lte: new Date()
        }
      }
    });
  }

  // Get notification count
  static async getUnreadCount(userId: string, campaignId?: string) {
    const where: any = {
      userId,
      status: 'UNREAD',
      OR: [
        { expiresAt: null },
        { expiresAt: { gt: new Date() } }
      ]
    };

    if (campaignId) {
      where.campaignId = campaignId;
    }

    return await prisma.notification.count({ where });
  }

  // Helper: Send friend request notification
  static async sendFriendRequest(receiverId: string, senderId: string, senderName: string) {
    return await this.createNotification({
      type: 'FRIEND_REQUEST',
      title: 'New Friend Request',
      message: `${senderName} sent you a friend request`,
      userId: receiverId,
      priority: 'NORMAL',
      actionUrl: '/friends',
      metadata: {
        senderId,
        senderName,
        type: 'friend_request'
      }
    });
  }

  // Helper: Send friend request accepted notification
  static async sendFriendRequestAccepted(userId: string, accepterId: string, accepterName: string) {
    return await this.createNotification({
      type: 'FRIEND_REQUEST',
      title: 'Friend Request Accepted',
      message: `${accepterName} accepted your friend request`,
      userId,
      priority: 'NORMAL',
      actionUrl: '/friends',
      metadata: {
        accepterId,
        accepterName,
        type: 'friend_request_accepted'
      }
    });
  }
}

export const notificationService = NotificationService;
export default NotificationService;
