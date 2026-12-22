import { useState, useEffect, useRef, useCallback } from 'react';
import { ArrowUp, ChevronDown } from 'lucide-react';
import { io as ioClient, Socket } from 'socket.io-client';
import { haptic } from '@/utils/native';
import { Face } from '@/components/ui/Face';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

interface SuiteChatMessage {
  id: string;
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  suiteRole: 'host' | 'guest';
  content: string;
  timestamp: string;
}

interface SuiteChatOverlayProps {
  suiteId: string;
}

export function SuiteChatOverlay({ suiteId }: SuiteChatOverlayProps) {
  const [messages, setMessages] = useState<SuiteChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token || !suiteId) return;

    const socket = ioClient(`${API_URL}/suite`, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      socket.emit('join-suite', { suiteId });
    });

    socket.on('disconnect', () => setConnected(false));

    // Chat messages
    socket.on('suite-chat-message', (msg: SuiteChatMessage) => {
      setMessages(prev => [...prev.slice(-100), msg]);
    });

    // System events → show as chat messages
    socket.on('guest-joined', (data: { userId: string; displayName: string }) => {
      setMessages(prev => [...prev.slice(-100), {
        id: `sys-join-${Date.now()}`,
        userId: 'system',
        displayName: 'System',
        suiteRole: 'guest' as const,
        content: `${data.displayName} joined`,
        timestamp: new Date().toISOString(),
      }]);
    });

    socket.on('guest-departed', (data: { userId: string; reason: string }) => {
      setMessages(prev => [...prev.slice(-100), {
        id: `sys-leave-${Date.now()}`,
        userId: 'system',
        displayName: 'System',
        suiteRole: 'guest' as const,
        content: `A guest ${data.reason === 'removed' ? 'was removed' : 'left'}`,
        timestamp: new Date().toISOString(),
      }]);
    });

    socket.on('suite-chat-blocked', (data: { reason: string }) => {
      setMessages(prev => [...prev.slice(-100), {
        id: `sys-block-${Date.now()}`,
        userId: 'system',
        displayName: 'System',
        suiteRole: 'guest' as const,
        content: data.reason,
        timestamp: new Date().toISOString(),
      }]);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [suiteId]);

  // Auto-scroll
  useEffect(() => {
    if (scrollRef.current && expanded) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, expanded]);

  const sendMessage = useCallback(() => {
    if (!input.trim() || !socketRef.current) return;
    haptic('light');
    socketRef.current.emit('suite-chat-message', { suiteId, content: input.trim() });
    setInput('');
  }, [input, suiteId]);

  const last = messages[messages.length - 1];
  const line = (msg: SuiteChatMessage) =>
    msg.userId === 'system' ? (
      <p className="text-body text-tertiary">{msg.content}</p>
    ) : (
      <div className="flex items-start gap-3 text-chat">
        <Face name={msg.displayName} src={msg.avatarUrl} size={28} className="-mt-[3px]" />
        <p className="min-w-0 flex-1 break-words text-secondary">
          <span className="font-[650] text-primary">{msg.displayName}</span>
          {msg.suiteRole === 'host' && <span className="ml-1.5 text-label text-tertiary">Host</span>} {msg.content}
        </p>
      </div>
    );

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => { setExpanded(true); haptic('light'); }}
        aria-label="Open the chat"
        className="mx-4 mt-3 block min-h-[44px] flex-none text-left active:opacity-60"
      >
        {last
          ? <span className="block truncate text-chat text-secondary">{last.userId !== 'system' && <span className="mr-1.5 font-[650] text-primary">{last.displayName}</span>}{last.content}</span>
          : <span className="text-body text-secondary">Chat with the people on camera</span>}
      </button>
    );
  }

  return (
    <div className="flex-none px-4 pt-1">
      <div className="flex items-center justify-between">
        <h2 className="t-name">Chat</h2>
        <button type="button" onClick={() => { setExpanded(false); haptic('light'); }} aria-label="Close the chat" className="top-action -mr-2.5">
          <ChevronDown aria-hidden className="h-6 w-6" strokeWidth={1.9} />
        </button>
      </div>
      <div ref={scrollRef} role="log" aria-label="Chat" className="scrollbar-hide h-[148px] space-y-2.5 overflow-y-auto overscroll-contain">
        {messages.length === 0 && <p className="text-body text-secondary">Nobody has written yet.</p>}
        {messages.map((msg) => <div key={msg.id}>{line(msg)}</div>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); sendMessage(); }} className="mt-2 flex gap-2.5">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={connected ? 'Say something' : 'Connecting'}
          aria-label="Message"
          maxLength={300}
          enterKeyHint="send"
          className="h-12 min-w-0 flex-1 rounded-full bg-ink-800 px-[18px] text-chat text-primary placeholder:text-tertiary focus:outline-none"
        />
        <button type="submit" disabled={!input.trim()} aria-label="Send" className="flex h-12 w-12 flex-none items-center justify-center rounded-full bg-gold-400 text-[color:var(--on-gold)] active:opacity-60 disabled:bg-ink-800 disabled:text-tertiary">
          <ArrowUp aria-hidden className="h-6 w-6" strokeWidth={2.2} />
        </button>
      </form>
    </div>
  );
}
