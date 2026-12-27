import * as React from 'react';
import { CheckCircle2, Copy, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { api, type SystemInfoResponse } from '@/lib/api';

export function DeveloperView() {
  const [info, setInfo] = React.useState<SystemInfoResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);

  const loadInfo = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getSystemInfo();
      setInfo(res);
    } catch {
      setError('Unable to verify backend & MCP connectivity.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const configuredBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '');
  const mcpPath = info?.mcpEndpoint ?? '/mcp';
  const endpointUrl =
    info?.publicMcpUrl ??
    (configuredBase
      ? `${configuredBase}${mcpPath}`
      : typeof window !== 'undefined' && window.location.port === '5173'
        ? `http://localhost:3000${mcpPath}`
        : `${typeof window !== 'undefined' ? window.location.origin : ''}${mcpPath}`);

  const configSnippet = JSON.stringify(
    {
      mcpServers: {
        'twiggy-genie': {
          url: endpointUrl,
          headers: {
            Authorization: 'Bearer <TOKEN_FROM_POST_API_EVAL_TOKEN>',
          },
        },
      },
    },
    null,
    2,
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(configSnippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures.
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#fafaf9] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-2xl space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-stone-900">Developer &amp; MCP</h2>
            <p className="mt-1 text-xs text-stone-500">
              Live remote MCP server status and external client configuration.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={loadInfo} disabled={loading}>
            <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            Verify
          </Button>
        </div>

        {loading && !info ? (
          <Card className="flex items-center justify-center gap-2 p-10 text-sm text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin text-orange-600" />
            Probing MCP server…
          </Card>
        ) : error ? (
          <Card className="border-red-200 bg-red-50 p-5 text-xs text-red-700">
            {error}
          </Card>
        ) : info ? (
          <>
            <Card className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-stone-400">
                    MCP Connectivity
                  </p>
                  <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
                    {info.mcpConnected ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        <span className="text-emerald-700">Connected</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-4 w-4 text-red-600" />
                        <span className="text-red-700">Unreachable</span>
                      </>
                    )}
                  </div>
                  {info.mcpError && (
                    <p className="mt-1 text-xs text-red-600">{info.mcpError}</p>
                  )}
                </div>

                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-stone-400">
                    Configured AI Model
                  </p>
                  <p className="mt-1 text-sm font-semibold text-stone-900">
                    {info.model}
                  </p>
                  <p className="text-xs text-stone-500">
                    Provider: {info.provider} ·{' '}
                    {info.llmConfigured ? 'API key configured' : 'API key missing'}
                  </p>
                </div>
              </div>

              <div className="border-t border-stone-100 pt-4">
                <p className="text-[11px] font-medium uppercase tracking-wider text-stone-400">
                  MCP Endpoint
                </p>
                <code className="mt-1 inline-block rounded bg-stone-100 px-2 py-1 font-mono text-xs text-stone-800">
                  {endpointUrl} (Streamable HTTP)
                </code>
              </div>

              <div className="border-t border-stone-100 pt-4">
                <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-stone-400">
                  Registered Tools ({info.registeredTools.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {info.registeredTools.map((tool) => (
                    <Badge key={tool} className="font-mono text-[11px]">
                      {tool}
                    </Badge>
                  ))}
                </div>
              </div>
            </Card>

            <Card className="p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-stone-900">
                  External MCP Client Config
                </h3>
                <Button variant="ghost" size="sm" onClick={handleCopy}>
                  <Copy className="h-3.5 w-3.5" />
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
              <p className="mt-1 text-xs text-stone-500">
                Request an isolated bearer token from{' '}
                <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[11px]">
                  POST /api/eval/token
                </code>
                . Raw tokens are never shown here.
              </p>
              <pre className="mt-3 overflow-x-auto rounded-lg bg-stone-900 p-3.5 font-mono text-xs text-stone-100">
                {configSnippet}
              </pre>
            </Card>
          </>
        ) : null}
      </div>
    </div>
  );
}
