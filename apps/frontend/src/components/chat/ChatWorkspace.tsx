import * as React from 'react';
import type {
  ConfirmationStage,
  RecommendationCard,
  SanitizedPendingPreview,
} from '@twiggy/shared';
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  Loader2,
  Sparkles,
  User,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SafeMarkdown } from '@/components/ui/safe-markdown';
import { formatInr } from '@/lib/format';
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
}: ChatWorkspaceProps) {
  const [input, setInput] = React.useState('');
  const bottomRef = React.useRef<HTMLDivElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);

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
          <WelcomeScreen onSelectPrompt={onSendMessage} disabled={streaming} />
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
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                              <div>
                                <p className="font-semibold">
                                  Order placed
                                  {msg.placedOrder.orderNumber
                                    ? ` · ${msg.placedOrder.orderNumber}`
                                    : ''}
                                </p>
                                <p className="text-[11px] text-emerald-800">
                                  {msg.placedOrder.totalRupees !== undefined
                                    ? formatInr(msg.placedOrder.totalRupees)
                                    : ''}
                                  {msg.placedOrder.etaMinutes
                                    ? ` · Est. ${msg.placedOrder.etaMinutes} min`
                                    : ''}{' '}
                                  · Simulated
                                </p>
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onTrackOrder(msg.placedOrder!.orderId)}
                              className="h-7 border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100"
                            >
                              Track order
                            </Button>
                          </div>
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
                ? 'Reply "confirm", "cancel", or request a change…'
                : 'Ask Genie what you’re craving…'
            }
            aria-label="Message Genie"
            className="max-h-32 min-h-[38px] flex-1 resize-none bg-transparent px-2 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none disabled:opacity-60"
          />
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
        <p className="mx-auto mt-1.5 max-w-3xl text-center text-[10px] text-stone-400">
          Orders are always simulated · Genie will always ask before placing an order
        </p>
      </div>
    </div>
  );
}
