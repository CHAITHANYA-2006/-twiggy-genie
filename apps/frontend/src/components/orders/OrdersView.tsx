import * as React from 'react';
import type { OrderStatus, OrderSummary, OrderView } from '@twiggy/shared';
import {
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Package,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { api, ApiClientError } from '@/lib/api';
import {
  formatDateTime,
  formatInr,
  isTerminalOrderStatus,
  ORDER_STATUS_META,
} from '@/lib/format';
import { cn } from '@/lib/utils';

const TIMELINE_STEPS: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

interface OrdersViewProps {
  orders: OrderSummary[];
  selectedOrderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  onOrdersUpdated: () => Promise<void>;
}

export function OrdersView({
  orders,
  selectedOrderId,
  onSelectOrder,
  onOrdersUpdated,
}: OrdersViewProps) {
  const [detail, setDetail] = React.useState<OrderView | null>(null);
  const [loadingDetail, setLoadingDetail] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const loadDetail = React.useCallback(async (orderId: string) => {
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await api.getOrder(orderId);
      setDetail(res);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to load order details.',
      );
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  React.useEffect(() => {
    if (!selectedOrderId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedOrderId);
  }, [selectedOrderId, loadDetail]);

  // Live authenticated SSE stream while the selected order is non-terminal (with polling fallback).
  React.useEffect(() => {
    if (!detail || isTerminalOrderStatus(detail.status)) return;
    const orderId = detail.id;
    const abort = new AbortController();
    let active = true;
    let fallbackTimer: number | null = null;

    const startFallback = () => {
      if (fallbackTimer !== null) return;
      fallbackTimer = window.setInterval(() => {
        api
          .getOrder(orderId)
          .then((fresh) => {
            if (!active) return;
            setDetail(fresh);
            void onOrdersUpdated();
          })
          .catch(() => undefined);
      }, 5000);
    };

    const run = async () => {
      try {
        const res = await api.openOrderStream(orderId, abort.signal);
        if (!res.body) {
          startFallback();
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          let sep = buf.indexOf('\n\n');
          while (sep !== -1) {
            const raw = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            const lines = raw.split('\n');
            const evLine = lines.find((l) => l.startsWith('event:'));
            const dLine = lines.find((l) => l.startsWith('data:'));
            if (evLine && dLine) {
              const evName = evLine.slice(6).trim();
              try {
                const payload = JSON.parse(dLine.slice(5).trim()) as {
                  order?: OrderView;
                };
                if (evName === 'order_status' && payload.order) {
                  setDetail(payload.order);
                  void onOrdersUpdated();
                } else if (evName === 'done') {
                  active = false;
                }
              } catch {
                // Ignore malformed event.
              }
            }
            sep = buf.indexOf('\n\n');
          }
        }
      } catch {
        if (active && !abort.signal.aborted) startFallback();
      }
    };

    void run();
    return () => {
      active = false;
      abort.abort();
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
    };
  }, [detail?.id, detail?.status]);

  const handleCancel = async () => {
    if (!detail) return;
    setCancelling(true);
    setError(null);
    try {
      const updated = await api.cancelOrder(detail.id, 'Cancelled from order tracking');
      setDetail(updated);
      await onOrdersUpdated();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to cancel this order.',
      );
    } finally {
      setCancelling(false);
    }
  };

  const canCancel =
    detail && (detail.status === 'PLACED' || detail.status === 'ACCEPTED');

  return (
    <div className="h-full overflow-y-auto bg-[#fafaf9] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-stone-900">Order History &amp; Tracking</h2>
            <p className="mt-0.5 text-xs text-stone-500">
              All orders and delivery statuses are simulated using backend timestamps.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void onOrdersUpdated();
              if (selectedOrderId) void loadDetail(selectedOrderId);
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        {orders.length === 0 ? (
          <Card className="mt-6 flex flex-col items-center justify-center py-16 text-center">
            <Package className="h-10 w-10 text-stone-300" />
            <p className="mt-3 text-sm font-semibold text-stone-700">No orders yet</p>
            <p className="mt-1 text-xs text-stone-500">
              Orders you confirm with Genie will appear here with live simulated tracking.
            </p>
          </Card>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Order list */}
            <div className="space-y-2.5 lg:col-span-5">
              {orders.map((order) => {
                const meta = ORDER_STATUS_META[order.status];
                const selected = order.id === selectedOrderId;
                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => onSelectOrder(order.id)}
                    className={cn(
                      'w-full rounded-xl border bg-white p-3.5 text-left transition-colors cursor-pointer',
                      selected
                        ? 'border-orange-400 ring-1 ring-orange-200'
                        : 'border-stone-200 hover:border-stone-300',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-stone-900">
                          {order.restaurantName}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-stone-500">
                          {order.orderNumber}
                        </p>
                      </div>
                      <Badge className={meta.badgeClass}>{meta.label}</Badge>
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-xs text-stone-600">
                      <span>
                        {order.itemCount} item{order.itemCount === 1 ? '' : 's'} ·{' '}
                        {formatDateTime(order.placedAt)}
                      </span>
                      <span className="font-bold text-stone-900">
                        {formatInr(order.totalRupees)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Detail & timeline */}
            <div className="lg:col-span-7">
              {!selectedOrderId ? (
                <Card className="flex h-full min-h-[260px] flex-col items-center justify-center p-8 text-center">
                  <p className="text-sm font-medium text-stone-600">
                    Select an order to view its tracking timeline and details.
                  </p>
                </Card>
              ) : loadingDetail && !detail ? (
                <Card className="flex min-h-[260px] items-center justify-center gap-2 p-8 text-sm text-stone-500">
                  <Loader2 className="h-4 w-4 animate-spin text-orange-600" />
                  Loading order details…
                </Card>
              ) : detail ? (
                <Card className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-100 pb-4">
                    <div>
                      <p className="font-mono text-xs text-stone-500">
                        {detail.orderNumber}
                      </p>
                      <h3 className="mt-0.5 text-lg font-bold text-stone-900">
                        {detail.restaurantName}
                      </h3>
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-stone-500">
                        <Clock className="h-3.5 w-3.5" />
                        Placed {formatDateTime(detail.placedAt)} · Est. {detail.etaMinutes} min
                      </p>
                    </div>
                    <Badge className={ORDER_STATUS_META[detail.status].badgeClass}>
                      {ORDER_STATUS_META[detail.status].label}
                    </Badge>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                    >
                      {error}
                    </div>
                  )}

                  {/* Visual timeline */}
                  <div className="mt-5">
                    <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-stone-400">
                      Delivery Progress (Simulated)
                    </p>
                    {detail.status === 'CANCELLED' ? (
                      <div className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-3 text-sm text-stone-700">
                        <XCircle className="h-5 w-5 text-stone-500" />
                        <div>
                          <p className="font-semibold">Order Cancelled</p>
                          <p className="text-xs text-stone-500">
                            {detail.cancellationReason || 'Cancelled by user'}
                            {detail.cancelledAt
                              ? ` · ${formatDateTime(detail.cancelledAt)}`
                              : ''}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {TIMELINE_STEPS.map((step, index) => {
                          const currentIdx = ORDER_STATUS_META[detail.status].stepIndex;
                          const completed = index <= currentIdx;
                          const event = detail.statusHistory.find(
                            (ev) => ev.toStatus === step,
                          );
                          return (
                            <div key={step} className="flex items-start gap-3">
                              <div className="flex flex-col items-center">
                                <div
                                  className={cn(
                                    'flex h-6 w-6 items-center justify-center rounded-full border text-xs',
                                    completed
                                      ? 'border-orange-600 bg-orange-600 text-white'
                                      : 'border-stone-200 bg-stone-50 text-stone-400',
                                  )}
                                >
                                  {completed ? (
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  ) : (
                                    <span>{index + 1}</span>
                                  )}
                                </div>
                                {index < TIMELINE_STEPS.length - 1 && (
                                  <div
                                    className={cn(
                                      'mt-1 h-4 w-0.5',
                                      index < currentIdx ? 'bg-orange-600' : 'bg-stone-200',
                                    )}
                                  />
                                )}
                              </div>
                              <div className="pb-1">
                                <p
                                  className={cn(
                                    'text-sm font-medium',
                                    completed ? 'text-stone-900' : 'text-stone-400',
                                  )}
                                >
                                  {ORDER_STATUS_META[step].label}
                                </p>
                                {event && (
                                  <p className="text-[11px] text-stone-500">
                                    {formatDateTime(event.createdAt)}
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Items & address */}
                  <div className="mt-5 border-t border-stone-100 pt-4">
                    <div className="space-y-1.5 text-xs">
                      {detail.items.map((item) => (
                        <div
                          key={item.dishId}
                          className="flex justify-between text-stone-700"
                        >
                          <span>
                            <strong className="text-stone-900">{item.quantity}×</strong>{' '}
                            {item.dishName}
                          </span>
                          <span className="font-medium text-stone-900">
                            {formatInr(item.lineTotalRupees)}
                          </span>
                        </div>
                      ))}
                      <div className="flex justify-between border-t border-stone-100 pt-2 text-sm font-bold text-stone-900">
                        <span>Total paid (simulated)</span>
                        <span>{formatInr(detail.pricing.totalRupees)}</span>
                      </div>
                    </div>

                    <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-400" />
                      <span>{detail.deliveryAddress}</span>
                    </p>
                  </div>

                  {/* Cancellation control */}
                  {canCancel && (
                    <div className="mt-4 flex justify-end">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={cancelling}
                        onClick={handleCancel}
                        className="border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
                      >
                        {cancelling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Cancel order
                      </Button>
                    </div>
                  )}
                </Card>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
