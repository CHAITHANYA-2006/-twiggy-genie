import * as React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldBan,
  XCircle,
} from 'lucide-react';
import { TOOL_LABELS } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface ToolActivityItem {
  callId: string;
  toolName: string;
  status: 'running' | 'success' | 'blocked' | 'error';
  summary: string;
  durationMs?: number;
  errorCode?: string;
}

export function ToolActivityTrace({ items }: { items: ToolActivityItem[] }) {
  const [expanded, setExpanded] = React.useState(false);

  if (items.length === 0) return null;

  const hasRunning = items.some((i) => i.status === 'running');
  const blockedCount = items.filter((i) => i.status === 'blocked').length;
  const errorCount = items.filter((i) => i.status === 'error').length;

  return (
    <div className="mb-2.5 rounded-lg border border-stone-200 bg-stone-50/80">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-stone-600 hover:text-stone-900 cursor-pointer"
        aria-expanded={expanded}
      >
        <span className="flex items-center gap-2 font-medium">
          {hasRunning ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
          ) : blockedCount > 0 || errorCount > 0 ? (
            <ShieldBan className="h-3.5 w-3.5 text-amber-600" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
          )}
          <span>
            {hasRunning
              ? TOOL_LABELS[items[items.length - 1]!.toolName] ?? 'Working…'
              : `MCP activity · ${items.length} tool call${items.length === 1 ? '' : 's'}`}
          </span>
          {!hasRunning && blockedCount > 0 && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
              {blockedCount} blocked
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-stone-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-stone-400" />
        )}
      </button>

      {expanded && (
        <div className="space-y-1.5 border-t border-stone-200 px-3 py-2.5">
          {items.map((item) => (
            <div
              key={item.callId}
              className="flex items-start gap-2 rounded-md border border-stone-200 bg-white px-2.5 py-2 text-xs"
            >
              <div className="mt-0.5 shrink-0">
                {item.status === 'running' && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
                )}
                {item.status === 'success' && (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                )}
                {item.status === 'blocked' && (
                  <ShieldBan className="h-3.5 w-3.5 text-amber-600" />
                )}
                {item.status === 'error' && (
                  <XCircle className="h-3.5 w-3.5 text-red-600" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-medium text-stone-900">
                    {TOOL_LABELS[item.toolName] ?? item.toolName}
                  </span>
                  <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[10px] text-stone-500">
                    {item.toolName}
                  </code>
                  {item.durationMs !== undefined && item.status !== 'running' && (
                    <span className="text-[10px] text-stone-400">
                      {item.durationMs}ms
                    </span>
                  )}
                  {item.errorCode && (
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px] font-medium',
                        item.status === 'blocked'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-red-50 text-red-700',
                      )}
                    >
                      {item.errorCode}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 break-words text-[11px] text-stone-600">
                  {item.summary}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
