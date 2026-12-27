import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AgentError } from './agentErrors.js';

export interface DiscoveredMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolExecutionResult {
  ok: boolean;
  text: string;
  data: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  durationMs: number;
}

export interface IMcpClientSession {
  listTools(): Promise<DiscoveredMcpTool[]>;
  callTool(
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<McpToolExecutionResult>;
  close(): Promise<void>;
}

export type McpClientFactory = (
  mcpServerUrl: string,
  bearerToken: string,
) => Promise<IMcpClientSession>;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AgentError('TOOL_TIMEOUT', `${label} timed out after ${timeoutMs}ms`, 504, true));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Authenticated single-user MCP client using the official MCP TypeScript SDK
 * over Streamable HTTP. Connections are NEVER shared across users and tokens
 * are NEVER passed to the LLM.
 */
export async function connectAuthenticatedMcpSession(
  mcpServerUrl: string,
  bearerToken: string,
): Promise<IMcpClientSession> {
  const client = new Client(
    { name: 'twiggy-genie-agent', version: '1.0.0' },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(new URL(mcpServerUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  try {
    await client.connect(transport);
  } catch (err) {
    throw new AgentError(
      'MCP_ERROR',
      `Failed to connect to MCP server: ${err instanceof Error ? err.message : String(err)}`,
      502,
      true,
    );
  }

  return {
    async listTools(): Promise<DiscoveredMcpTool[]> {
      const res = await client.listTools();
      return res.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as Record<string, unknown> | undefined,
      }));
    },

    async callTool(
      toolName: string,
      args: Record<string, unknown>,
      timeoutMs: number,
    ): Promise<McpToolExecutionResult> {
      const start = performance.now();
      const raw = await withTimeout(
        client.callTool({ name: toolName, arguments: args }),
        timeoutMs,
        `MCP tool "${toolName}"`,
      );
      const durationMs = Math.max(0, Math.round(performance.now() - start));

      const typed = raw as {
        isError?: boolean;
        content?: Array<{ type: string; text?: string }>;
        structuredContent?: Record<string, unknown>;
      };

      const text =
        typed.content
          ?.filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('\n') ?? '';

      const data = typed.structuredContent ?? {};

      if (typed.isError || data.ok === false) {
        const errObj = data.error as { code?: string; message?: string } | undefined;
        return {
          ok: false,
          text,
          data,
          errorCode: errObj?.code ?? 'MCP_ERROR',
          errorMessage: errObj?.message ?? (text || 'Tool call failed'),
          durationMs,
        };
      }

      return {
        ok: true,
        text,
        data,
        durationMs,
      };
    },

    async close(): Promise<void> {
      try {
        await client.close();
      } catch {
        // Best-effort close on teardown.
      }
    },
  };
}
