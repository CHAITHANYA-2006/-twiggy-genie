import * as React from 'react';
import type {
  AuthResponse,
  CartView,
  ChatRequest,
  ConfirmationStage,
  ConversationMessage,
  ConversationSummary,
  OrderSummary,
  ProfileResponse,
  RecommendationCard,
  SanitizedPendingPreview,
  ToolTraceRecord,
} from '@twiggy/shared';
import { Loader2, Menu, ShoppingBag, Sparkles } from 'lucide-react';
import { AuthPage } from '@/components/auth/AuthPage';
import { ChatWorkspace, type UiChatMessage } from '@/components/chat/ChatWorkspace';
import type { ToolActivityItem } from '@/components/chat/ToolActivityTrace';
import { DeveloperView } from '@/components/developer/DeveloperView';
import { GroupJoinPage } from '@/components/groups/GroupJoinPage';
import { GroupOrderView } from '@/components/groups/GroupOrderView';
import { LeftSidebar, type ActiveView } from '@/components/layout/LeftSidebar';
import { RightCartSidebar } from '@/components/layout/RightCartSidebar';
import { OrdersView } from '@/components/orders/OrdersView';
import { ProfileView } from '@/components/profile/ProfileView';
import { Sheet } from '@/components/ui/sheet';
import {
  api,
  ApiClientError,
  type ContextualRecsData,
  getStoredToken,
  setStoredToken,
} from '@/lib/api';
import { formatFriendlyError } from '@/lib/errors';
import { isTerminalOrderStatus } from '@/lib/format';
import { consumeSseStream } from '@/lib/sse';

function mapStoredMessages(msgs: ConversationMessage[]): UiChatMessage[] {
  return msgs
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const meta = m.metadata ?? {};
      const toolActivity = Array.isArray(meta.toolActivity)
        ? (meta.toolActivity as ToolTraceRecord[]).map<ToolActivityItem>((t) => ({
            callId: t.callId,
            toolName: t.toolName,
            status: t.blocked ? 'blocked' : t.ok ? 'success' : 'error',
            summary: t.summary,
            durationMs: t.durationMs,
            errorCode: t.errorCode,
          }))
        : undefined;
      const recommendations = Array.isArray(meta.recommendations)
        ? (meta.recommendations as RecommendationCard[])
        : undefined;
      return {
        id: m.id,
        role: m.role as 'user' | 'assistant',
        content: m.content,
        createdAt: m.createdAt,
        toolActivity,
        recommendations,
      };
    });
}

export function App() {
  const [bootstrapping, setBootstrapping] = React.useState(true);
  const [profile, setProfile] = React.useState<ProfileResponse | null>(null);
  const [activeView, setActiveView] = React.useState<ActiveView>('chat');

  const [conversations, setConversations] = React.useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<UiChatMessage[]>([]);
  const [loadingConversation, setLoadingConversation] = React.useState(false);

  const [pendingPreview, setPendingPreview] = React.useState<SanitizedPendingPreview | null>(null);
  const [confirmationStage, setConfirmationStage] = React.useState<ConfirmationStage>('idle');

  const [cart, setCart] = React.useState<CartView | null>(null);
  const [loadingCart, setLoadingCart] = React.useState(false);
  const [cartMutating, setCartMutating] = React.useState(false);

  const [orders, setOrders] = React.useState<OrderSummary[]>([]);
  const [selectedOrderId, setSelectedOrderId] = React.useState<string | null>(null);
  const [contextualRecs, setContextualRecs] = React.useState<ContextualRecsData | null>(null);

  const inviteTokenFromUrl = React.useMemo(() => {
    if (typeof window === 'undefined') return null;
    const param = new URLSearchParams(window.location.search).get('groupInvite');
    return param && param.startsWith('tgg_') ? param : null;
  }, []);

  const [streaming, setStreaming] = React.useState(false);
  const [errorBanner, setErrorBanner] = React.useState<{
    title: string;
    description: string;
    recoverable: boolean;
  } | null>(null);

  const [leftSheetOpen, setLeftSheetOpen] = React.useState(false);
  const [rightSheetOpen, setRightSheetOpen] = React.useState(false);

  const streamAbortRef = React.useRef<AbortController | null>(null);

  const clearUserState = React.useCallback(() => {
    streamAbortRef.current?.abort();
    setStoredToken(null);
    setProfile(null);
    setConversations([]);
    setActiveConversationId(null);
    setMessages([]);
    setPendingPreview(null);
    setConfirmationStage('idle');
    setCart(null);
    setOrders([]);
    setSelectedOrderId(null);
    setContextualRecs(null);
    setErrorBanner(null);
    setActiveView('chat');
    setLeftSheetOpen(false);
    setRightSheetOpen(false);
  }, []);

  const handleApiError = React.useCallback(
    (err: unknown) => {
      if (err instanceof ApiClientError && err.status === 401) {
        clearUserState();
        return;
      }
      const code = err instanceof ApiClientError ? err.code : undefined;
      const msg = err instanceof Error ? err.message : undefined;
      setErrorBanner(formatFriendlyError(code, msg));
    },
    [clearUserState],
  );

  const refreshCart = React.useCallback(async () => {
    try {
      const next = await api.getCart();
      setCart(next);
      return next;
    } catch (err) {
      handleApiError(err);
      return null;
    }
  }, [handleApiError]);

  const refreshOrders = React.useCallback(async () => {
    try {
      const res = await api.listOrders();
      setOrders(res.orders);
      return res.orders;
    } catch (err) {
      handleApiError(err);
      return [];
    }
  }, [handleApiError]);

  const refreshConversations = React.useCallback(async () => {
    try {
      const res = await api.listConversations();
      setConversations(res.conversations);
      return res.conversations;
    } catch (err) {
      handleApiError(err);
      return [];
    }
  }, [handleApiError]);

  const hydrateSession = React.useCallback(async () => {
    setLoadingCart(true);
    try {
      const [prof, cartRes, convRes, ordRes] = await Promise.all([
        api.getProfile(),
        api.getCart(),
        api.listConversations(),
        api.listOrders(),
      ]);
      setProfile(prof);
      setCart(cartRes);
      setConversations(convRes.conversations);
      setOrders(ordRes.orders);
      // Fetch time-of-day, verified free weather (when reachable), and preference memory non-blockingly.
      api
        .getRecommendations(new Date().getHours(), true)
        .then((recs) => setContextualRecs(recs))
        .catch(() => undefined);
    } catch {
      clearUserState();
    } finally {
      setLoadingCart(false);
      setBootstrapping(false);
    }
  }, [clearUserState]);

  React.useEffect(() => {
    if (!getStoredToken()) {
      setBootstrapping(false);
      return;
    }
    void hydrateSession();
  }, [hydrateSession]);

  // Poll active order list quietly while non-terminal orders exist.
  const activeOrders = React.useMemo(
    () => orders.filter((o) => !isTerminalOrderStatus(o.status)),
    [orders],
  );
  React.useEffect(() => {
    if (!profile || activeOrders.length === 0) return;
    const id = window.setInterval(() => {
      void refreshOrders();
    }, 8000);
    return () => window.clearInterval(id);
  }, [profile, activeOrders.length, refreshOrders]);

  const handleAuthenticated = async (auth: AuthResponse) => {
    setStoredToken(auth.token);
    setProfile(auth.profile);
    setErrorBanner(null);
    await hydrateSession();
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Clear client state regardless of server logout response.
    }
    clearUserState();
  };

  const handleNewChat = () => {
    streamAbortRef.current?.abort();
    setActiveConversationId(null);
    setMessages([]);
    setPendingPreview(null);
    setConfirmationStage('idle');
    setErrorBanner(null);
    setActiveView('chat');
    setLeftSheetOpen(false);
  };

  const handleSelectConversation = async (id: string) => {
    streamAbortRef.current?.abort();
    setActiveView('chat');
    setLeftSheetOpen(false);
    setLoadingConversation(true);
    setErrorBanner(null);
    try {
      const detail = await api.getConversation(id);
      setActiveConversationId(detail.id);
      setMessages(mapStoredMessages(detail.messages));
      setPendingPreview(detail.state.pendingPreview);
      setConfirmationStage(detail.state.confirmationStage);
      await refreshCart();
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoadingConversation(false);
    }
  };

  const runChatTurn = async (payload: ChatRequest, displayMessage: string) => {
    if (streaming) return;
    setStreaming(true);
    setErrorBanner(null);
    setActiveView('chat');

    const userMsgId = `u_${Date.now()}`;
    const assistantMsgId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        content: displayMessage,
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        toolActivity: [],
        recommendations: [],
      },
    ]);

    const abortController = new AbortController();
    streamAbortRef.current = abortController;
    let streamConvId: string | null =
      payload.conversationId ?? activeConversationId ?? null;

    const patchAssistant = (updater: (m: UiChatMessage) => UiChatMessage) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
      );
    };

    try {
      const response = await api.openChatStream(
        {
          ...payload,
          conversationId: payload.conversationId ?? activeConversationId ?? undefined,
        },
        abortController.signal,
      );

      await consumeSseStream(
        response,
        (event) => {
          switch (event.type) {
            case 'message_start':
              streamConvId = event.data.conversationId;
              setActiveConversationId(event.data.conversationId);
              break;
            case 'text_delta':
              patchAssistant((m) => ({
                ...m,
                content: m.content + event.data.delta,
              }));
              break;
            case 'tool_call_start':
              patchAssistant((m) => ({
                ...m,
                toolActivity: [
                  ...(m.toolActivity ?? []),
                  {
                    callId: event.data.callId,
                    toolName: event.data.toolName,
                    status: 'running',
                    summary: event.data.summary,
                  },
                ],
              }));
              break;
            case 'tool_call_result':
              patchAssistant((m) => {
                const existing = m.toolActivity ?? [];
                const found = existing.some((t) => t.callId === event.data.callId);
                const updatedItem: ToolActivityItem = {
                  callId: event.data.callId,
                  toolName: event.data.toolName,
                  status: event.data.blocked
                    ? 'blocked'
                    : event.data.ok
                      ? 'success'
                      : 'error',
                  summary: event.data.summary,
                  durationMs: event.data.durationMs,
                  errorCode: event.data.errorCode,
                };
                return {
                  ...m,
                  toolActivity: found
                    ? existing.map((t) =>
                        t.callId === event.data.callId ? updatedItem : t,
                      )
                    : [...existing, updatedItem],
                };
              });
              break;
            case 'recommendations':
              patchAssistant((m) => ({
                ...m,
                recommendations: event.data.items,
              }));
              break;
            case 'cart_updated':
              void refreshCart();
              break;
            case 'order_preview': {
              const p = event.data.preview;
              setPendingPreview({
                previewId: event.data.previewId,
                expiresAt: p.expiresAt,
                cartVersion: p.cartVersion,
                restaurantId: p.restaurantId,
                restaurantName: p.restaurantName,
                totalPaise: p.pricing.totalPaise,
                totalRupees: p.pricing.totalRupees,
                etaMinutes: p.eta.totalEtaMinutes,
                deliveryAddress: p.deliveryAddress,
                items: p.items.map((i) => ({
                  dishId: i.dishId,
                  dishName: i.dishName,
                  quantity: i.quantity,
                  unitPriceRupees: i.unitPriceRupees,
                  lineTotalRupees: i.lineTotalRupees,
                })),
                strictBudgetRupees: p.strictBudgetRupees,
                maxEtaMinutes: p.maxEtaMinutes,
                effectiveAllergens: p.effectiveAllergens,
                requiresHighValueConfirmation: p.requiresHighValueConfirmation,
                requiresProfileBudgetOverride: (p.budgetWarnings ?? []).some(
                  (w) => w.type === 'PROFILE_BUDGET_EXCEEDED',
                ),
                normalApprovalGranted: false,
                highValueApprovalGranted: false,
                budgetOverrideApprovalGranted: false,
              });
              break;
            }
            case 'confirmation_required':
              setConfirmationStage(event.data.stage);
              break;
            case 'order_placed': {
              const ord = event.data.order;
              setPendingPreview(null);
              setConfirmationStage('order_placed');
              patchAssistant((m) => ({
                ...m,
                placedOrder: {
                  orderId: String(ord.order_id ?? ord.id ?? ''),
                  orderNumber:
                    typeof ord.order_number === 'string' ? ord.order_number : undefined,
                  totalRupees:
                    typeof ord.total_rupees === 'number' ? ord.total_rupees : undefined,
                  etaMinutes:
                    typeof ord.eta_minutes === 'number' ? ord.eta_minutes : undefined,
                  status: typeof ord.status === 'string' ? ord.status : 'PLACED',
                },
              }));
              void refreshOrders();
              void refreshCart();
              break;
            }
            case 'error':
              setErrorBanner(
                formatFriendlyError(event.data.code, event.data.message),
              );
              break;
            case 'done':
              setConfirmationStage(event.data.confirmationStage);
              if (
                event.data.outcome === 'order_placed' ||
                event.data.outcome === 'cancelled' ||
                event.data.confirmationStage === 'idle'
              ) {
                if (event.data.confirmationStage === 'idle') {
                  setPendingPreview(null);
                }
              }
              break;
          }
        },
        abortController.signal,
      );

      // Reconcile authoritative state after stream completes.
      await Promise.all([refreshCart(), refreshConversations(), refreshOrders()]);
      if (streamConvId) {
        const latest = await api.getConversation(streamConvId).catch(() => null);
        if (latest) {
          setPendingPreview(latest.state.pendingPreview);
          setConfirmationStage(latest.state.confirmationStage);
        }
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        handleApiError(err);
        // Never blindly retry state-changing requests — reconcile authoritative backend state.
        await Promise.all([refreshCart(), refreshOrders()]);
      }
    } finally {
      setStreaming(false);
    }
  };

  const handleSendMessage = (text: string) => {
    void runChatTurn({ message: text }, text);
  };

  const handlePreviewAction = (
    action:
      | 'confirm_order'
      | 'confirm_high_value'
      | 'confirm_budget_override'
      | 'reject_preview',
    previewId: string,
  ) => {
    const labelMap = {
      confirm_order: 'Yes, confirm the order.',
      confirm_high_value: 'Yes, I confirm this high-value order.',
      confirm_budget_override: 'Yes, I approve overriding my saved profile budget.',
      reject_preview: 'No, cancel this order preview.',
    };
    void runChatTurn(
      {
        message: labelMap[action],
        action,
        previewId,
      },
      labelMap[action],
    );
  };

  const handleAddDishFromCard = async (item: RecommendationCard) => {
    setCartMutating(true);
    setErrorBanner(null);
    try {
      const nextCart = await api.addToCart(item.dishId, 1, false);
      setCart(nextCart);
      // Cart mutation invalidates pending preview.
      if (pendingPreview) {
        setPendingPreview(null);
        setConfirmationStage('idle');
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'CART_RESTAURANT_CONFLICT') {
        const ok = window.confirm(
          `Your cart currently has items from another restaurant. Replace it with "${item.dishName}" from ${item.restaurantName}?`,
        );
        if (ok) {
          try {
            const replaced = await api.addToCart(item.dishId, 1, true);
            setCart(replaced);
            setPendingPreview(null);
            setConfirmationStage('idle');
          } catch (innerErr) {
            handleApiError(innerErr);
          }
        }
      } else {
        handleApiError(err);
      }
    } finally {
      setCartMutating(false);
    }
  };

  const handleUpdateCartQuantity = async (dishId: string, quantity: number) => {
    setCartMutating(true);
    setErrorBanner(null);
    try {
      const nextCart = await api.setCartItemQuantity(dishId, quantity);
      setCart(nextCart);
      if (pendingPreview) {
        setPendingPreview(null);
        setConfirmationStage('idle');
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setCartMutating(false);
    }
  };

  const handleRemoveCartItem = async (dishId: string) => {
    setCartMutating(true);
    setErrorBanner(null);
    try {
      const nextCart = await api.removeCartItem(dishId);
      setCart(nextCart);
      if (pendingPreview) {
        setPendingPreview(null);
        setConfirmationStage('idle');
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setCartMutating(false);
    }
  };

  const handleClearCart = async () => {
    setCartMutating(true);
    setErrorBanner(null);
    try {
      const nextCart = await api.clearCart();
      setCart(nextCart);
      setPendingPreview(null);
      setConfirmationStage('idle');
    } catch (err) {
      handleApiError(err);
    } finally {
      setCartMutating(false);
    }
  };

  const handleRequestPreview = () => {
    setRightSheetOpen(false);
    void runChatTurn({ message: 'Please preview my current cart order.' }, 'Please preview my current cart order.');
  };

  const handleTrackOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    setActiveView('orders');
    setRightSheetOpen(false);
  };

  const handleProfileUpdated = async (updated: ProfileResponse) => {
    setProfile(updated);
    // Safety/address/budget updates invalidate any pending confirmation.
    setPendingPreview(null);
    setConfirmationStage('idle');
    await refreshCart();
  };

  if (inviteTokenFromUrl) {
    return <GroupJoinPage inviteToken={inviteTokenFromUrl} />;
  }

  if (bootstrapping) {
    return (
      <div className="flex h-screen items-center justify-center gap-2 bg-[#fafaf9] text-sm text-stone-500">
        <Loader2 className="h-5 w-5 animate-spin text-orange-600" />
        Loading Twiggy Genie…
      </div>
    );
  }

  if (!profile) {
    return <AuthPage onAuthenticated={handleAuthenticated} />;
  }

  const sidebarContent = (
    <LeftSidebar
      profile={profile}
      conversations={conversations}
      activeConversationId={activeConversationId}
      activeView={activeView}
      activeOrderCount={activeOrders.length}
      onSelectView={(view) => {
        setActiveView(view);
        setLeftSheetOpen(false);
      }}
      onNewChat={handleNewChat}
      onSelectConversation={(id) => void handleSelectConversation(id)}
      onLogout={() => void handleLogout()}
    />
  );

  const cartContent = (
    <RightCartSidebar
      cart={cart}
      loading={loadingCart}
      mutating={cartMutating || streaming}
      activeOrder={activeOrders[0] ?? null}
      onUpdateQuantity={(dishId, qty) => void handleUpdateCartQuantity(dishId, qty)}
      onRemoveItem={(dishId) => void handleRemoveCartItem(dishId)}
      onClearCart={() => void handleClearCart()}
      onRequestPreview={handleRequestPreview}
      onTrackOrder={handleTrackOrder}
    />
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#fafaf9]">
      {/* Mobile top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-stone-200 bg-white px-3 lg:hidden">
        <button
          type="button"
          onClick={() => setLeftSheetOpen(true)}
          aria-label="Open navigation menu"
          className="rounded-lg p-2 text-stone-700 hover:bg-stone-100 cursor-pointer"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-orange-600 text-white">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <span className="text-sm font-bold text-stone-900">Twiggy Genie</span>
        </div>

        <button
          type="button"
          onClick={() => setRightSheetOpen(true)}
          aria-label="Open cart"
          className="relative rounded-lg p-2 text-stone-700 hover:bg-stone-100 cursor-pointer"
        >
          <ShoppingBag className="h-5 w-5" />
          {cart && cart.itemCount > 0 && (
            <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-bold text-white">
              {cart.itemCount}
            </span>
          )}
        </button>
      </header>

      {/* Main 3-column desktop layout */}
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 border-r border-stone-200 lg:block xl:w-72">
          {sidebarContent}
        </aside>

        <main className="relative min-w-0 flex-1">
          {/* Compact cart toggle visible on lg-to-xl laptops when right sidebar collapses */}
          <button
            type="button"
            onClick={() => setRightSheetOpen(true)}
            aria-label="Open cart"
            className="fixed bottom-20 right-4 z-30 hidden items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-800 shadow-md hover:bg-stone-50 lg:flex xl:hidden cursor-pointer"
          >
            <ShoppingBag className="h-4 w-4 text-orange-600" />
            <span>Cart</span>
            {cart && cart.itemCount > 0 && (
              <span className="rounded-full bg-orange-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {cart.itemCount}
              </span>
            )}
          </button>
          {activeView === 'chat' && (
            <ChatWorkspace
              messages={messages}
              loadingConversation={loadingConversation}
              streaming={streaming}
              pendingPreview={pendingPreview}
              confirmationStage={confirmationStage}
              currentCartVersion={cart?.version ?? null}
              errorBanner={errorBanner}
              onDismissError={() => setErrorBanner(null)}
              onSendMessage={handleSendMessage}
              onAddDish={(dish) => void handleAddDishFromCard(dish)}
              onPreviewAction={handlePreviewAction}
              onEditCart={() => setRightSheetOpen(true)}
              onRequestFreshPreview={handleRequestPreview}
              onTrackOrder={handleTrackOrder}
              contextualRecs={contextualRecs}
            />
          )}
          {activeView === 'orders' && (
            <OrdersView
              orders={orders}
              selectedOrderId={selectedOrderId}
              onSelectOrder={setSelectedOrderId}
              onOrdersUpdated={async () => {
                await refreshOrders();
              }}
            />
          )}
          {activeView === 'groups' && (
            <GroupOrderView
              onSentToCart={async () => {
                await refreshCart();
              }}
              onRequestPreview={handleRequestPreview}
            />
          )}
          {activeView === 'profile' && (
            <ProfileView
              profile={profile}
              onProfileUpdated={(updated) => void handleProfileUpdated(updated)}
            />
          )}
          {activeView === 'developer' && <DeveloperView />}
        </main>

        <aside className="hidden w-80 shrink-0 border-l border-stone-200 xl:block">
          {cartContent}
        </aside>
      </div>

      {/* Mobile slide-over drawers */}
      <Sheet
        open={leftSheetOpen}
        onClose={() => setLeftSheetOpen(false)}
        side="left"
        title="Menu"
      >
        {sidebarContent}
      </Sheet>
      <Sheet
        open={rightSheetOpen}
        onClose={() => setRightSheetOpen(false)}
        side="right"
        title="Your Cart"
      >
        <RightCartSidebar
          cart={cart}
          loading={loadingCart}
          mutating={cartMutating || streaming}
          activeOrder={activeOrders[0] ?? null}
          onUpdateQuantity={(dishId, qty) => void handleUpdateCartQuantity(dishId, qty)}
          onRemoveItem={(dishId) => void handleRemoveCartItem(dishId)}
          onClearCart={() => void handleClearCart()}
          onRequestPreview={handleRequestPreview}
          onTrackOrder={handleTrackOrder}
          compactHeader
        />
      </Sheet>
    </div>
  );
}

export default App;
