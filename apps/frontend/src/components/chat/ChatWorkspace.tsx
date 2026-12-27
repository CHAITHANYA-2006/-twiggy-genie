import * as React from 'react';
import type {
  ConfirmationStage,
  RecommendationCard,
  SanitizedPendingPreview,
} from '@twiggy/shared';
import {
  AlertCircle,
  ArrowUp,
  Loader2,
  Mic,
  MicOff,
  Sparkles,
  User,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SafeMarkdown } from '@/components/ui/safe-markdown';
import type { ContextualRecsData } from '@/lib/api';
import { LiveOrderTracker } from './LiveOrderTracker';
import { OrderPreviewCard } from './OrderPreviewCard';
import { RecommendationCards } from './RecommendationCards';
import { ToolActivityTrace, type ToolActivityItem } from './ToolActivityTrace';
import { WelcomeScreen } from './WelcomeScreen';

export interface UiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  toolActivity?: ToolActivityItem[];
  recommendations?: RecommendationCard[];
  placedOrder?: {
    orderId: string;
    orderNumber?: string;
    totalRupees?: number;
    etaMinutes?: number;
    status?: string;
  };
}

interface ChatWorkspaceProps {
  messages: UiChatMessage[];
  loadingConversation: boolean;
  streaming: boolean;
  pendingPreview: SanitizedPendingPreview | null;
  confirmationStage: ConfirmationStage;
  currentCartVersion: number | null;
  errorBanner: { title: string; description: string; recoverable: boolean } | null;
  onDismissError: () => void;
  onSendMessage: (message: string) => void;
  onAddDish: (item: RecommendationCard) => void;
  onPreviewAction: (
    action:
      | 'confirm_order'
      | 'confirm_high_value'
      | 'confirm_budget_override'
      | 'reject_preview',
    previewId: string,
  ) => void;
  onEditCart: () => void;
  onRequestFreshPreview: () => void;
  onTrackOrder: (orderId: string) => void;
  contextualRecs?: ContextualRecsData | null;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export function ChatWorkspace({
  messages,
  loadingConversation,
  streaming,
  pendingPreview,
  confirmationStage,
  currentCartVersion,
  errorBanner,
  onDismissError,
  onSendMessage,
  onAddDish,
  onPreviewAction,
  onEditCart,
  onRequestFreshPreview,
  onTrackOrder,
  contextualRecs,
}: ChatWorkspaceProps) {
  const [input, setInput] = React.useState('');
  const [listening, setListening] = React.useState(false);
  const [voiceNote, setVoiceNote] = React.useState<string | null>(null);
  const [speakReplies, setSpeakReplies] = React.useState(false);
  const lastSpokenIdRef = React.useRef<string | null>(null);
  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  const bottomRef = React.useRef<HTMLDivElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);

  const speechRecCtor = React.useMemo(() => {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
  }, []);

  React.useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Optional spoken assistant replies (never auto-submits or auto-confirms anything).
  React.useEffect(() => {
    if (!speakReplies || streaming) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.content.trim());
    if (!last || last.id === lastSpokenIdRef.current) return;
    lastSpokenIdRef.current = last.id;
    window.speechSynthesis.cancel();
    const clean = last.content.replace(/[*_`#>]/g, '').slice(0, 600);
    const utt = new SpeechSynthesisUtterance(clean);
    utt.rate = 1.0;
    window.speechSynthesis.speak(utt);
  }, [messages, streaming, speakReplies]);

  const toggleListening = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    if (!speechRecCtor) {
      setVoiceNote('Voice input is not supported in this browser — please type instead.');
      return;
    }
    setVoiceNote(null);
    const rec = new speechRecCtor();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (ev) => {
      let transcript = '';
      for (let i = 0; i < ev.results.length; i++) {
        transcript += ev.results[i]?.[0]?.transcript ?? '';
      }
      // Put transcript in editable input ONLY — never auto-send or auto-confirm!
      setInput(transcript.trim());
    };
    rec.onerror = (ev) => {
      setListening(false);
      setVoiceNote(
        ev.error === 'not-allowed'
          ? 'Microphone permission denied. Type your request instead.'
          : 'Voice capture stopped. Edit or type your message below.',
      );
    };
    rec.onend = () => {
      setListening(false);
      textareaRef.current?.focus();
    };
    recognitionRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
      setVoiceNote('Unable to start microphone right now.');
    }
  };

  const toggleSpeak = () => {
    if (speakReplies && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakReplies((v) => !v);
  };

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, streaming, pendingPreview]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || streaming) return;
    setInput('');
    onSendMessage(trimmed);
    textareaRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#fafaf9]">
      {/* Message area */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6"
        role="log"
        aria-live="polite"
        aria-label="Conversation with Genie"
      >
        {loadingConversation ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin text-orange-600" />
            Restoring conversation…
          </div>
        ) : messages.length === 0 ? (
          <WelcomeScreen
            onSelectPrompt={onSendMessage}
            disabled={streaming}
            contextualRecs={contextualRecs}
          />
        ) : (
          <div className="mx-auto max-w-3xl space-y-5">
            {messages.map((msg, idx) => {
              const isUser = msg.role === 'user';
              const isLastAssistant =
                !isUser && idx === messages.length - 1;

              return (
                <div
                  key={msg.id}
                  className={isUser ? 'flex justify-end' : 'flex items-start gap-3'}
                >
                  {!isUser && (
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange-600 text-white shadow-xs">
                      <Sparkles className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={
                      isUser
                        ? 'max-w-[85%] rounded-2xl rounded-br-sm bg-stone-900 px-4 py-2.5 text-sm leading-relaxed text-white shadow-xs'
                        : 'min-w-0 flex-1'
                    }
                  >
                    {isUser ? (
                      <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                    ) : (
                      <div className="rounded-2xl rounded-tl-sm border border-stone-200 bg-white px-4 py-3.5 shadow-xs">
                        {msg.toolActivity && msg.toolActivity.length > 0 && (
                          <ToolActivityTrace items={msg.toolActivity} />
                        )}

                        {msg.content ? (
                          <SafeMarkdown content={msg.content} />
                        ) : streaming && isLastAssistant ? (
                          <div className="flex items-center gap-2 text-xs text-stone-500">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
                            Thinking…
                          </div>
                        ) : null}

                        {msg.recommendations && msg.recommendations.length > 0 && (
                          <RecommendationCards
                            items={msg.recommendations}
                            onAddDish={onAddDish}
                            disabled={streaming}
                          />
                        )}

                        {msg.placedOrder && (
                          <LiveOrderTracker
                            orderId={msg.placedOrder.orderId}
                            orderNumber={msg.placedOrder.orderNumber}
                            initialStatus={msg.placedOrder.status}
                            initialTotalRupees={msg.placedOrder.totalRupees}
                            initialEtaMinutes={msg.placedOrder.etaMinutes}
                            onTrackOrder={onTrackOrder}
                          />
                        )}
                      </div>
                    )}
                  </div>

                  {isUser && (
                    <div className="ml-2 mt-0.5 hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-stone-200 text-stone-600 sm:flex">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              );
            })}

            {/* Active pending order preview bound to server confirmation state */}
            {pendingPreview && (
              <div className="mx-auto max-w-3xl pl-0 sm:pl-11">
                <OrderPreviewCard
                  preview={pendingPreview}
                  stage={confirmationStage}
                  currentCartVersion={currentCartVersion}
                  busy={streaming}
                  onAction={onPreviewAction}
                  onEditCart={onEditCart}
                  onRequestFreshPreview={onRequestFreshPreview}
                />
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Error banner */}
      {errorBanner && (
        <div
          role="alert"
          className="mx-4 mb-2 flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 sm:mx-6"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
            <div>
              <p className="font-semibold">{errorBanner.title}</p>
              <p className="mt-0.5 text-red-700">{errorBanner.description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="text-[11px] font-medium text-red-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="border-t border-stone-200 bg-white px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-stone-200 bg-stone-50 p-2 focus-within:border-orange-400 focus-within:bg-white">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={streaming}
            placeholder={
              pendingPreview
                ? 'Reply confirm or cancel…'
                : 'Message Genie…'
            }
            aria-label="Message Genie"
            className="max-h-32 min-h-[38px] flex-1 resize-none bg-transparent px-2 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none disabled:opacity-60"
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={toggleListening}
            disabled={streaming}
            aria-label={listening ? 'Stop voice input' : 'Start voice input'}
            title={
              speechRecCtor
                ? listening
                  ? 'Listening… click to stop'
                  : 'Speak your order (uses browser speech recognition)'
                : 'Voice input unsupported in this browser'
            }
            className={`h-9 w-9 shrink-0 rounded-xl ${
              listening ? 'bg-red-100 text-red-700 animate-pulse' : 'text-stone-500 hover:bg-stone-200'
            }`}
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={toggleSpeak}
            aria-label={speakReplies ? 'Mute spoken replies' : 'Speak assistant replies'}
            title={speakReplies ? 'Spoken replies on (click to mute)' : 'Enable spoken replies'}
            className={`h-9 w-9 shrink-0 rounded-xl ${
              speakReplies ? 'bg-orange-100 text-orange-700' : 'text-stone-500 hover:bg-stone-200'
            }`}
          >
            {speakReplies ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </Button>
          <Button
            type="button"
            size="icon"
            onClick={submit}
            disabled={streaming || !input.trim()}
            aria-label="Send message"
            className="h-9 w-9 shrink-0 rounded-xl"
          >
            {streaming ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowUp className="h-4 w-4" />
            )}
          </Button>
        </div>
        {(listening || voiceNote) && (
          <p className="mx-auto mt-1 max-w-3xl text-center text-[11px] font-medium text-orange-700">
            {listening
              ? 'Listening… transcript is editable before sending (never auto-confirms orders).'
              : voiceNote}
          </p>
        )}
        <p className="mx-auto mt-1.5 max-w-3xl text-center text-[10px] text-stone-400">
          Orders are always simulated · Genie will always ask before placing an order
        </p>
      </div>
    </div>
  );
}
