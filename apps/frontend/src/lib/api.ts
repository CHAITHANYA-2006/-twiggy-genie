import type {
  AuthResponse,
  CartView,
  ChatRequest,
  ConversationDetail,
  ConversationMessage,
  ConversationSummary,
  LoginRequest,
  OrderSummary,
  OrderView,
  ProfileResponse,
  SignupRequest,
  UpdateProfileInput,
} from '@twiggy/shared';

const TOKEN_STORAGE_KEY = 'twiggy_genie_bearer_token';

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (private browsing).
  }
}

function getApiBase(): string {
  // Default empty string leverages Vite dev proxy (`/api` -> http://localhost:3000)
  // and works seamlessly when served from same origin.
  const configured = import.meta.env.VITE_API_BASE_URL as string | undefined;
  return configured ? configured.replace(/\/+$/, '') : '';
}

export function apiUrl(path: string): string {
  return `${getApiBase()}${path}`;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let res: Response;
  try {
    res = await fetch(apiUrl(path), { ...options, headers });
  } catch {
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the Twiggy Genie backend. Make sure the server is running.',
    );
  }

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errObj = (json as { error?: { code?: string; message?: string; details?: unknown } })?.error;
    throw new ApiClientError(
      res.status,
      errObj?.code ?? 'INTERNAL_ERROR',
      errObj?.message ?? `Request failed (HTTP ${res.status})`,
      errObj?.details,
    );
  }

  return json as T;
}

export interface SystemInfoResponse {
  provider: string;
  model: string;
  llmConfigured: boolean;
  mcpEndpoint: string;
  publicMcpUrl?: string | null;
  mcpConnected: boolean;
  registeredTools: string[];
  mcpError: string | null;
}

export const api = {
  signup(input: SignupRequest) {
    return requestJson<AuthResponse>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  login(input: LoginRequest) {
    return requestJson<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  logout() {
    return requestJson<{ loggedOut: boolean }>('/api/auth/logout', {
      method: 'POST',
    });
  },
  getProfile() {
    return requestJson<ProfileResponse>('/api/profile');
  },
  updateProfile(input: UpdateProfileInput) {
    return requestJson<ProfileResponse>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  getCart() {
    return requestJson<CartView>('/api/cart');
  },
  addToCart(dishId: string, quantity = 1, replaceCart = false) {
    return requestJson<CartView>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dishId, quantity, replaceCart }),
    });
  },
  setCartItemQuantity(dishId: string, quantity: number) {
    return requestJson<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    });
  },
  removeCartItem(dishId: string) {
    return requestJson<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'DELETE',
    });
  },
  clearCart() {
    return requestJson<CartView>('/api/cart', {
      method: 'DELETE',
    });
  },
  listOrders() {
    return requestJson<{ orders: OrderSummary[] }>('/api/orders');
  },
  getOrder(orderId: string) {
    return requestJson<OrderView>(`/api/orders/${encodeURIComponent(orderId)}`);
  },
  cancelOrder(orderId: string, reason?: string) {
    return requestJson<OrderView>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },
  listConversations() {
    return requestJson<{ conversations: ConversationSummary[] }>('/api/conversations');
  },
  getConversation(conversationId: string) {
    return requestJson<ConversationDetail>(
      `/api/conversations/${encodeURIComponent(conversationId)}`,
    );
  },
  getConversationMessages(conversationId: string) {
    return requestJson<{ messages: ConversationMessage[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    );
  },
  getSystemInfo() {
    return requestJson<SystemInfoResponse>('/api/system/info');
  },
  async openChatStream(
    body: ChatRequest,
    signal?: AbortSignal,
  ): Promise<Response> {
    const token = getStoredToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let res: Response;
    try {
      res = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new ApiClientError(
        0,
        'NETWORK_ERROR',
        'Unable to reach the Twiggy Genie backend. Make sure the server is running.',
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let errObj: { code?: string; message?: string } | undefined;
      try {
        errObj = (JSON.parse(text) as { error?: { code?: string; message?: string } })?.error;
      } catch {
        errObj = undefined;
      }
      throw new ApiClientError(
        res.status,
        errObj?.code ?? 'INTERNAL_ERROR',
        errObj?.message ?? `Chat request failed (HTTP ${res.status})`,
      );
    }

    return res;
  },
};
