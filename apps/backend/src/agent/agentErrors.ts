export type AgentErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_TIMEOUT'
  | 'TOOL_TIMEOUT'
  | 'LIMIT_EXCEEDED'
  | 'POLICY_BLOCKED'
  | 'MCP_ERROR'
  | 'CONVERSATION_NOT_FOUND'
  | 'CONFLICTING_TURN';

export class AgentError extends Error {
  constructor(
    public readonly code: AgentErrorCode,
    message: string,
    public readonly statusCode: number = 500,
    public readonly recoverable: boolean = true,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AgentError';
  }
}
