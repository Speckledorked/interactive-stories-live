// src/lib/realtime/pusher-client.ts

import Pusher from 'pusher-js';

let pusherInstance: Pusher | null = null;

export function isPusherConfigured(): boolean {
  return !!(process.env.NEXT_PUBLIC_PUSHER_KEY && process.env.NEXT_PUBLIC_PUSHER_CLUSTER);
}

export function getPusherClient(): Pusher | null {
  if (typeof window === 'undefined') return null;
  if (!pusherInstance) {
    const pusherKey = process.env.NEXT_PUBLIC_PUSHER_KEY;
    const pusherCluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER;

    if (!pusherKey || !pusherCluster) {
      console.warn('Pusher is not configured. Real-time features will be disabled. Configure NEXT_PUBLIC_PUSHER_KEY and NEXT_PUBLIC_PUSHER_CLUSTER to enable real-time updates.');
      return null;
    }

    pusherInstance = new Pusher(pusherKey, {
      cluster: pusherCluster,
      forceTLS: true,
      // #491: every channel is `private-` now, and pusher-js will not
      // subscribe to one without a signed grant from this endpoint. No
      // credentials are configured here on purpose — the session lives in
      // httpOnly cookies the browser attaches to a same-origin POST by
      // itself, which is also why there is nothing here for a script on
      // another origin to borrow.
      authEndpoint: '/api/pusher/auth',
    });
  }
  return pusherInstance;
}

/** One listener's hold on a channel. */
export interface OpenChannel {
  bind(event: string, handler: (data: any) => void): void;
  /** Let go: this listener's handlers stop, and nobody else's do. */
  close(): void;
}

// The page shares one connection, and several parts of it listen to the same
// channel. Unsubscribing ends the channel for all of them, so only the last
// listener to close does it, and nothing outside this file may.
const listeners = new Map<string, number>();

/** Listen to a channel, or null where live updates are not set up. */
export function openChannel(name: string): OpenChannel | null {
  const pusher = getPusherClient();
  if (!pusher) return null;
  const channel = pusher.subscribe(name);
  listeners.set(name, (listeners.get(name) ?? 0) + 1);
  const bound: Array<[string, (data: any) => void]> = [];
  let open = true;
  return {
    bind(event, handler) {
      bound.push([event, handler]);
      channel.bind(event, handler);
    },
    close() {
      if (!open) return;
      open = false;
      for (const [event, handler] of bound) channel.unbind(event, handler);
      const left = (listeners.get(name) ?? 1) - 1;
      if (left > 0) { listeners.set(name, left); return; }
      listeners.delete(name);
      pusher.unsubscribe(name);
    },
  };
}

// Message event types for type safety
export interface RealtimeMessage {
  id: string;
  content: string;
  type: 'IN_CHARACTER' | 'OUT_OF_CHARACTER' | 'WHISPER' | 'SYSTEM';
  authorId: string;
  campaignId: string;
  sceneId?: string;
  targetUserId?: string;
  characterId?: string;
  createdAt: string;
  author: {
    id: string;
    name?: string;
  };
  targetUser?: {
    id: string;
    name?: string;
  };
  character?: {
    id: string;
    name: string;
  };
}

export interface RealtimeNoteUpdate {
  id: string;
  title: string;
  content: string;
  visibility: 'PRIVATE' | 'GM' | 'SHARED';
  authorId: string;
  campaignId: string;
  action: 'created' | 'updated' | 'deleted';
  author: {
    id: string;
    name?: string;
  };
}
