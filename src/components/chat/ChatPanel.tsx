// src/components/chat/ChatPanel.tsx

'use client';

import { useState, useEffect, useRef } from 'react';
import { Message } from '@prisma/client';
import { getPusherClient, subscribeToCampaignMessages, subscribeToUserWhispers, unsubscribeFromChannel, RealtimeMessage, isPusherConfigured } from '@/lib/realtime/pusher-client';
import { authenticatedFetch } from '@/lib/clientAuth';
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Tabs } from '@/components/ui/tabs'
import { campaignChannel, userChannel } from '@/lib/realtime/channels'
import { useRealtimeReconnect } from '@/hooks/useRealtimeReconnect'

interface ChatPanelProps {
  campaignId: string;
  currentUserId: string;
  currentUserName: string;
  userCharacters: Array<{ id: string; name: string; }>;
  sceneId?: string;
  icOnly?: boolean; // If true, only show IC messages and force IC mode
}

type MessageType = 'OUT_OF_CHARACTER' | 'IN_CHARACTER' | 'WHISPER';

export default function ChatPanel({
  campaignId,
  currentUserId,
  currentUserName,
  userCharacters,
  sceneId,
  icOnly = false
}: ChatPanelProps) {
  const [messages, setMessages] = useState<RealtimeMessage[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [messageType, setMessageType] = useState<MessageType>(icOnly ? 'IN_CHARACTER' : 'OUT_OF_CHARACTER');
  const [selectedCharacter, setSelectedCharacter] = useState<string>('');
  const [whisperTarget, setWhisperTarget] = useState<string>('');
  const [isTyping, setIsTyping] = useState(false);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const [campaignMembers, setCampaignMembers] = useState<Array<{ id: string; name: string; email: string; }>>([]);
  const [loading, setLoading] = useState(false);
  
  const listRef = useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Nothing to choose when there is only one.
  useEffect(() => {
    if (userCharacters.length === 1) setSelectedCharacter(userCharacters[0].id);
  }, [userCharacters]);

  // Scroll the list, never the page: scrollIntoView moves every ancestor too,
  // which opened the story page on this panel instead of on the scene (#628).
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages]);

  // Load initial messages and campaign members
  useEffect(() => {
    fetchMessages();
    fetchCampaignMembers();
  }, [campaignId, sceneId]);

  // #502: chat after the initial load is entirely event-driven, and Pusher
  // events published while disconnected are gone. So a dropped connection
  // did not degrade this panel, it froze it — indistinguishable from a
  // quiet table, with nothing prompting a reload. Re-read on recovery.
  useRealtimeReconnect(() => { fetchMessages(); });

  // Set up real-time subscriptions
  useEffect(() => {
    // Check if Pusher is configured before attempting to use it
    if (!isPusherConfigured()) {
      console.warn('Pusher is not configured. Real-time chat features will be disabled. Configure NEXT_PUBLIC_PUSHER_KEY and NEXT_PUBLIC_PUSHER_CLUSTER to enable real-time updates.');
      return;
    }

    try {
      const campaignSub = subscribeToCampaignMessages(campaignId);
      const whisperChannel = subscribeToUserWhispers(currentUserId);

      if (!campaignSub || !whisperChannel) {
        console.warn('Could not subscribe to Pusher channels. Real-time chat features will be disabled.');
        return;
      }

      // Listen for new messages
      campaignSub.bind('new-message', (message: RealtimeMessage) => {
        setMessages(prev => [...prev, message]);
      });

      // Listen for whispers
      whisperChannel.bind('new-whisper', (message: RealtimeMessage) => {
        setMessages(prev => [...prev, message]);
      });

      // Listen for typing indicators
      campaignSub.bind('user-typing', ({ userId, userName, isTyping }: any) => {
        if (userId !== currentUserId) {
          setTypingUsers(prev => {
            if (isTyping) {
              return prev.includes(userName) ? prev : [...prev, userName];
            } else {
              return prev.filter(name => name !== userName);
            }
          });
        }
      });

      return () => {
        campaignSub.unbind_all();
        whisperChannel.unbind_all();
        // #413: goes through the helper rather than re-doing the
        // getPusherClient dance inline. unsubscribeFromChannel had zero
        // callers while this hand-rolled equivalent sat right here — an
        // uncalled cleanup function usually means a leak, and the honest
        // answer here was "no leak, just two ways to do one thing".
        unsubscribeFromChannel(campaignChannel(campaignId));
        unsubscribeFromChannel(userChannel(currentUserId));
      };
    } catch (error) {
      console.error('Failed to initialize Pusher:', error);
      // Chat will still work, just without real-time updates
    }
  }, [campaignId, currentUserId]);

  const fetchMessages = async () => {
    try {
      const params = new URLSearchParams();
      if (sceneId) params.append('sceneId', sceneId);
      params.append('limit', '50');

      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/messages?${params}`);

      if (response.ok) {
        const data = await response.json();
        setMessages(data.messages);
      }
    } catch (error) {
      console.error('Error fetching messages:', error);
    }
  };

  const fetchCampaignMembers = async () => {
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/members`);

      if (response.ok) {
        const data = await response.json();
        setCampaignMembers(data.members.map((m: any) => ({
          id: m.user.id,
          name: m.user.name || m.user.email,
          email: m.user.email
        })));
      }
    } catch (error) {
      console.error('Error fetching campaign members:', error);
    }
  };

  const sendTypingIndicator = async (typing: boolean) => {
    try {
      await authenticatedFetch(`/api/campaigns/${campaignId}/typing`, {
        method: 'POST',
        body: JSON.stringify({ isTyping: typing }),
      });
    } catch (error) {
      console.error('Error sending typing indicator:', error);
    }
  };

  const handleInputChange = (value: string) => {
    setNewMessage(value);

    // Handle typing indicators
    if (value.trim() && !isTyping) {
      setIsTyping(true);
      sendTypingIndicator(true);
    }

    // Clear existing timeout
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    // Set new timeout to stop typing indicator
    typingTimeoutRef.current = setTimeout(() => {
      setIsTyping(false);
      sendTypingIndicator(false);
    }, 1000);
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!newMessage.trim()) return;

    // Validation
    if (messageType === 'IN_CHARACTER' && !selectedCharacter) {
      alert('Please select a character for IC messages');
      return;
    }

    if (messageType === 'WHISPER' && !whisperTarget) {
      alert('Please select a recipient for whispers');
      return;
    }

    setLoading(true);

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: newMessage.trim(),
          type: messageType,
          sceneId: sceneId,
          characterId: messageType === 'IN_CHARACTER' ? selectedCharacter : null,
          targetUserId: messageType === 'WHISPER' ? whisperTarget : null,
        }),
      });

      if (response.ok) {
        setNewMessage('');
        // Stop typing indicator
        setIsTyping(false);
        sendTypingIndicator(false);
      } else {
        const error = await response.json();
        alert(`Error: ${error.error}`);
      }
    } catch (error) {
      console.error('Error sending message:', error);
      alert('Failed to send message');
    } finally {
      setLoading(false);
    }
  };

  const formatMessage = (message: RealtimeMessage) => {
    const isWhisper = message.type === 'WHISPER';
    const isIC = message.type === 'IN_CHARACTER';
    const isOwnMessage = message.authorId === currentUserId;
    const isWhisperToMe = isWhisper && (message.targetUserId === currentUserId || message.authorId === currentUserId);

    // Don't show whispers that aren't for this user
    if (isWhisper && !isWhisperToMe) return null;

    let authorName = message.author.name || message.author.email;
    if (isIC && message.character) {
      authorName = message.character.name;
    }

    let prefix = '';
    if (isWhisper) {
      const targetName = message.targetUser?.name || message.targetUser?.email || 'Unknown';
      prefix = isOwnMessage ? `[Whisper to ${targetName}] ` : '[Whisper] ';
    } else if (isIC) {
      prefix = '[IC] ';
    } else {
      prefix = '[OOC] ';
    }

    return (
      <div key={message.id} className={`p-3 rounded-lg ${
        isOwnMessage ? 'bg-myth-accent/10 ml-8' : 'bg-myth-surface-sunken mr-8'
      } ${isWhisper ? 'border-l-4 border-myth-info' : ''}`}>
        <div className="flex items-center gap-2 mb-1">
          <span className={`text-sm font-semibold ${
            isIC ? 'text-myth-good' : isWhisper ? 'text-myth-info' : 'text-myth-ink-muted'
          }`}>
            {prefix}{authorName}
          </span>
          <span className="font-mono text-xs text-myth-ink-faint">
            {new Date(message.createdAt).toLocaleTimeString()}
          </span>
        </div>
        <div className="text-myth-ink whitespace-pre-wrap">{message.content}</div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-96 border border-myth-border bg-myth-surface rounded-lg">
      {/* Header */}
      <div className="p-4 border-b border-myth-border">
        <h3 className="font-display text-myth-ink">{icOnly ? 'Say something in character' : 'Campaign Chat'}</h3>
        {typingUsers.length > 0 && (
          <p className="text-sm text-myth-ink-faint italic">
            {typingUsers.join(', ')} {typingUsers.length === 1 ? 'is' : 'are'} typing...
          </p>
        )}
      </div>

      {/* Messages */}
      <div ref={listRef} className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages
          .filter(msg => !icOnly || msg.type === 'IN_CHARACTER')
          .map(formatMessage)
          .filter(Boolean)}
      </div>

      {/* Input Area */}
      <div className="p-4 border-t border-myth-border">
        {/* Message Type Controls - hide if IC only mode */}
        {!icOnly && (
          <Tabs
            variant="pill"
            aria-label="Message type"
            value={messageType}
            onChange={(v) => setMessageType(v as typeof messageType)}
            className="mb-3 self-start"
            items={[
              { key: 'OUT_OF_CHARACTER', label: 'OOC' },
              { key: 'IN_CHARACTER', label: 'IC' },
              { key: 'WHISPER', label: 'Whisper' },
            ]}
          />
        )}

        {/* Character Selection for IC */}
        {(messageType === 'IN_CHARACTER' || icOnly) && (
          <Select
            wrapperClassName="w-full mb-3"
            value={selectedCharacter}
            onChange={(e) => setSelectedCharacter(e.target.value)}
            required
          >
            <option value="">Select Character...</option>
            {userCharacters.map(char => (
              <option key={char.id} value={char.id}>{char.name}</option>
            ))}
          </Select>
        )}

        {/* Whisper Target Selection */}
        {messageType === 'WHISPER' && !icOnly && (
          <Select
            wrapperClassName="w-full mb-3"
            value={whisperTarget}
            onChange={(e) => setWhisperTarget(e.target.value)}
            required
          >
            <option value="">Whisper to...</option>
            {campaignMembers.filter(m => m.id !== currentUserId).map(member => (
              <option key={member.id} value={member.id}>{member.name}</option>
            ))}
          </Select>
        )}

        {/* Message Input */}
        <form onSubmit={sendMessage} className="flex gap-2">
          <Input
            wrapperClassName="flex-1"
            type="text"
            value={newMessage}
            onChange={(e) => handleInputChange(e.target.value)}
            placeholder={
              messageType === 'WHISPER' ? 'Type your whisper...' :
              messageType === 'IN_CHARACTER' ? 'Say something in character...' :
              'Type your message...'
            }
            disabled={loading}
          />
          <Button
            variant="primary"
            type="submit"
            disabled={loading || !newMessage.trim()}
          >
            Send
          </Button>
        </form>
      </div>
    </div>
  );
}
