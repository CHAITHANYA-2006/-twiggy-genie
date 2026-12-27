import type { ConversationSummary, ProfileResponse } from '@twiggy/shared';
import {
  Code2,
  LogOut,
  MessageSquare,
  Package,
  Plus,
  Sparkles,
  UserCircle2,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DIET_LABELS, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export type ActiveView = 'chat' | 'orders' | 'groups' | 'profile' | 'developer';

interface LeftSidebarProps {
  profile: ProfileResponse;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  activeView: ActiveView;
  activeOrderCount: number;
  onSelectView: (view: ActiveView) => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onLogout: () => void;
}

export function LeftSidebar({
  profile,
  conversations,
  activeConversationId,
  activeView,
  activeOrderCount,
  onSelectView,
  onNewChat,
  onSelectConversation,
  onLogout,
}: LeftSidebarProps) {
  return (
    <div className="flex h-full flex-col bg-white">
      {/* Brand header */}
      <div className="flex items-center gap-2.5 border-b border-stone-200 px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600 text-white shadow-xs">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-bold tracking-tight text-stone-900">
            Twiggy Genie
          </h1>
          <p className="truncate text-[11px] text-stone-500">Order food with AI</p>
        </div>
      </div>

      {/* Primary New Chat CTA */}
      <div className="p-3">
        <Button onClick={onNewChat} className="w-full justify-start" size="default">
          <Plus className="h-4 w-4" />
          New chat
        </Button>
      </div>

      {/* Navigation */}
      <nav aria-label="Main navigation" className="space-y-0.5 px-3">
        <button
          type="button"
          onClick={() => onSelectView('chat')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
            activeView === 'chat'
              ? 'bg-orange-50 text-orange-700'
              : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900',
          )}
        >
          <MessageSquare className="h-4 w-4" />
          Genie Chat
        </button>

        <button
          type="button"
          onClick={() => onSelectView('orders')}
          className={cn(
            'flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
            activeView === 'orders'
              ? 'bg-orange-50 text-orange-700'
              : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900',
          )}
        >
          <span className="flex items-center gap-2.5">
            <Package className="h-4 w-4" />
            Order History
          </span>
          {activeOrderCount > 0 && (
            <span className="rounded-full bg-orange-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              {activeOrderCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectView('groups')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
            activeView === 'groups'
              ? 'bg-orange-50 text-orange-700'
              : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900',
          )}
        >
          <Users className="h-4 w-4" />
          Group Order
        </button>

        <button
          type="button"
          onClick={() => onSelectView('profile')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
            activeView === 'profile'
              ? 'bg-orange-50 text-orange-700'
              : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900',
          )}
        >
          <UserCircle2 className="h-4 w-4" />
          Profile &amp; Settings
        </button>

        <button
          type="button"
          onClick={() => onSelectView('developer')}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
            activeView === 'developer'
              ? 'bg-orange-50 text-orange-700'
              : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900',
          )}
        >
          <Code2 className="h-4 w-4" />
          Developer &amp; MCP
        </button>
      </nav>

      {/* Recent conversations */}
      <div className="mt-5 flex min-h-0 flex-1 flex-col border-t border-stone-100 pt-3">
        <p className="px-4 pb-2 text-[11px] font-semibold uppercase tracking-wider text-stone-400">
          Recent chats
        </p>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2">
          {conversations.length === 0 ? (
            <p className="px-2 py-3 text-xs text-stone-400">
              Your conversations will appear here.
            </p>
          ) : (
            conversations.map((conv) => {
              const isSelected =
                activeView === 'chat' && conv.id === activeConversationId;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => onSelectConversation(conv.id)}
                  className={cn(
                    'flex w-full flex-col rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                    isSelected
                      ? 'bg-stone-100 text-stone-900'
                      : 'text-stone-600 hover:bg-stone-50 hover:text-stone-900',
                  )}
                >
                  <span className="truncate text-xs font-medium">
                    {conv.title || 'New food order'}
                  </span>
                  <span className="mt-0.5 text-[10px] text-stone-400">
                    {formatRelativeTime(conv.updatedAt)}
                    {conv.confirmationStage === 'awaiting_confirmation' ||
                    conv.confirmationStage === 'awaiting_high_value_approval'
                      ? ' · Awaiting confirmation'
                      : ''}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Dietary preference summary + logout */}
      <div className="border-t border-stone-200 p-3">
        <button
          type="button"
          onClick={() => onSelectView('profile')}
          className="mb-2 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-left transition-colors hover:bg-stone-100 cursor-pointer"
        >
          <p className="truncate text-xs font-semibold text-stone-900">
            {profile.name}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-stone-600">
            {DIET_LABELS[profile.diet]} · {profile.city}
          </p>
          <p className="mt-0.5 truncate text-[10px] text-stone-500">
            {profile.allergens.length > 0
              ? `No ${profile.allergens.join(', ')}`
              : 'No allergen exclusions'}
            {profile.defaultBudget ? ` · ₹${profile.defaultBudget} budget` : ''}
          </p>
        </button>

        <Button
          variant="ghost"
          size="sm"
          onClick={onLogout}
          className="w-full justify-start text-stone-600"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </Button>
      </div>
    </div>
  );
}
