import * as React from 'react';
import type { OrderView } from '@twiggy/shared';
import { CheckCircle2, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatInr, isTerminalOrderStatus, ORDER_STATUS_META } from '@/lib/format';

interface LiveOrderTrackerProps {
  orderId: string;
  orderNumber?: string;
  initialStatus?: string;
  initialTotalRupees?: number;
  initialEtaMinutes?: number;
  onTrackOrder: (orderId: string) => void;
}

/**
 * Inline real-time SSE order tracker pushed directly into the chat thread.
 * Handles deduplication, clean teardown at terminal states, and polling fallback.
 */
export function LiveOrderTracker({
  orderId,
  orderNumber,
  initialStatus = 'PLACED',
  initialTotalRupees,
  initialEtaMinutes,
  onTrackOrder,
}: LiveOrderTrackerProps) {
  const [status, setStatus] = React.useState(initialStatus);
  const [totalRupees, setTotalRupees] = React.useState(initialTotalRupees);
  const [etaMinutes, setEtaMinutes] = React.useState(initialEtaMinutes);
  const [liveConnected, setLiveConnected] = React.useState(false);

  React.useEffect(() => {
    if (!orderId || isTerminalOrderStatus(status as OrderView['status'])) return;
    const abort = new AbortController();
    let active = true;
    let fallbackTimer: number | null = null;

    const startPollingFallback = () => {
      if (fallbackTimer !== null) return;
      fallbackTimer = window.setInterval(() => {
        api
          .getOrder(orderId)
          .then((ord) => {
            if (!active) return;
            setStatus(ord.status);
            setTotalRupees(ord.pricing.totalRupees);
            setEtaMinutes(ord.etaMinutes);
            if (isTerminalOrderStatus(ord.status) && fallbackTimer !== null) {
              window.clearInterval(fallbackTimer);
            }
          })
          .catch(() => undefined);
      }, 5000);
    };

    const runStream = async () => {
      try {
        const res = await api.openOrderStream(orderId, abort.signal);
        if (!res.body) {
          startPollingFallback();
          return;
        }
        setLiveConnected(true);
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
                  status?: string;
                };
                if (evName === 'order_status' && payload.order) {
                  setStatus(payload.order.status);
                  setTotalRupees(payload.order.pricing.totalRupees);
                  setEtaMinutes(payload.order.etaMinutes);
                } else if (evName === 'done' && payload.status) {
                  setStatus(payload.status);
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
        if (active && !abort.signal.aborted) {
          setLiveConnected(false);
          startPollingFallback();
        }
      }
    };

    void runStream();
    return () => {
      active = false;
      abort.abort();
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
    };
  }, [orderId, status]);

  const meta =
    ORDER_STATUS_META[status as keyof typeof ORDER_STATUS_META] ??
    ORDER_STATUS_META.PLACED;
  const terminal = isTerminalOrderStatus(status as OrderView['status']);

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
      <div className="flex items-center gap-2">
        {terminal ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
        ) : (
          <Radio
            className={`h-4 w-4 shrink-0 text-emerald-600 ${liveConnected ? 'animate-pulse' : ''}`}
          />
        )}
        <div>
          <p className="font-semibold">
            {meta.label}
            {orderNumber ? ` · ${orderNumber}` : ''}
          </p>
          <p className="text-[11px] text-emerald-800">
            {totalRupees !== undefined ? formatInr(totalRupees) : ''}
            {etaMinutes ? ` · Est. ${etaMinutes} min` : ''}
            {terminal ? ' · Completed' : liveConnected ? ' · Live updates' : ' · Auto-updating'} · Simulated
          </p>
        </div>
      </div>
      <Button
        size="sm"
        variant="outline"
        onClick={() => onTrackOrder(orderId)}
        className="h-7 border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100"
      >
        View timeline
      </Button>
    </div>
  );
}
