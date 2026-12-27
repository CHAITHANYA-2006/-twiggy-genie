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

export interface ContextualRecsData {
  contextual: {
    mealSlot: string;
    mealLabel: string;
    localHour: number;
    weatherAvailable: boolean;
    weather: {
      temperatureC: number;
      precipitationMm: number;
      condition: string;
      isRainy: boolean;
      isHot: boolean;
      isCool: boolean;
      source: 'open-meteo';
      fetchedAt: string;
    } | null;
    weatherNote: string;
    suggestedCuisines: string[];
    contextualHint: string;
    items: Array<{
      dishId: string;
      dishName: string;
      restaurantId: string;
      restaurantName: string;
      priceRupees: number;
      vegType: 'veg' | 'egg' | 'nonveg';
      jainFriendly: boolean;
      allergens: string[];
      spiceLevel: number;
      rating: number;
      etaMinutes: number;
    }>;
  };
  preferences: {
    totalPastOrders: number;
    averageOrderRupees: number | null;
    topCuisines: Array<{ cuisine: string; count: number }>;
    lastOrder: {
      orderId: string;
      orderNumber: string;
      restaurantId: string;
      restaurantName: string;
      totalRupees: number;
      placedAt: string;
      items: Array<{ dishId: string; dishName: string; quantity: number }>;
    } | null;
    revalidatedRecommendations: Array<{
      dishId: string;
      dishName: string;
      restaurantId: string;
      restaurantName: string;
      priceRupees: number;
      vegType: 'veg' | 'egg' | 'nonveg';
      jainFriendly: boolean;
      allergens: string[];
      spiceLevel: number;
      rating: number;
      etaMinutes: number;
    }>;
  };
}

export interface GroupOrderViewData {
  id: string;
  title: string;
  status: 'open' | 'locked' | 'checked_out' | 'cancelled' | 'expired';
  version: number;
  restaurantId: string | null;
  restaurantName: string | null;
  expiresAt: string;
  isOwner: boolean;
  myParticipantId: string | null;
  participants: Array<{
    id: string;
    displayName: string;
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    isOwner: boolean;
  }>;
  items: Array<{
    id: string;
    participantId: string;
    participantName: string;
    dishId: string;
    dishName: string;
    vegType: string;
    allergens: string[];
    quantity: number;
    unitPriceRupees: number;
    lineTotalRupees: number;
  }>;
  totalRupees: number;
  itemCount: number;
  combinedAllergens: string[];
  strictestDiet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  updatedAt: string;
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
  getRecommendations(localHour?: number, includeWeather = true) {
    const qs = new URLSearchParams();
    if (localHour !== undefined) qs.set('localHour', String(localHour));
    if (!includeWeather) qs.set('weather', 'false');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<ContextualRecsData>(`/api/recommendations${suffix}`);
  },
  async openOrderStream(orderId: string, signal?: AbortSignal): Promise<Response> {
    const token = getStoredToken();
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(apiUrl(`/api/orders/${orderId}/stream`), {
      method: 'GET',
      headers,
      signal,
    });
    if (!res.ok) {
      throw new ApiClientError(res.status, 'STREAM_ERROR', `Order stream failed (${res.status})`);
    }
    return res;
  },
  listGroups() {
    return requestJson<{ groups: GroupOrderViewData[] }>('/api/groups');
  },
  createGroup(input: { title: string; ttlMinutes?: number }) {
    return requestJson<{ group: GroupOrderViewData; inviteToken: string }>(
      '/api/groups',
      { method: 'POST', body: JSON.stringify(input) },
    );
  },
  joinGroup(
    inviteToken: string,
    input: { displayName: string; diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg'; allergens: string[] },
  ) {
    return requestJson<{ group: GroupOrderViewData; participantToken: string }>(
      `/api/groups/join/${encodeURIComponent(inviteToken)}`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  },
  getGroup(groupId: string, participantToken?: string) {
    const headers: Record<string, string> = {};
    if (participantToken) headers['X-Group-Participant-Token'] = participantToken;
    return requestJson<GroupOrderViewData>(`/api/groups/${groupId}`, { headers });
  },
  setGroupItem(
    groupId: string,
    dishId: string,
    quantity: number,
    participantToken?: string,
  ) {
    const headers: Record<string, string> = {};
    if (participantToken) headers['X-Group-Participant-Token'] = participantToken;
    return requestJson<GroupOrderViewData>(`/api/groups/${groupId}/items`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ dishId, quantity }),
    });
  },
  checkoutGroupToCart(
    groupId: string,
    expectedVersion?: number,
    replacePersonalCart = false,
  ) {
    return requestJson<{ group: GroupOrderViewData; cart: CartView }>(
      `/api/groups/${groupId}/checkout-to-cart`,
      {
        method: 'POST',
        body: JSON.stringify({ expectedVersion, replacePersonalCart }),
      },
    );
  },
  searchGroupCatalog(groupId: string, q: string, participantToken?: string) {
    const headers: Record<string, string> = {};
    if (participantToken) headers['X-Group-Participant-Token'] = participantToken;
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return requestJson<{
      restaurantLocked: boolean;
      restaurantId: string | null;
      dishes: Array<{
        dishId: string;
        dishName: string;
        restaurantId: string;
        restaurantName: string;
        cuisine: string;
        priceRupees: number;
        vegType: string;
        jainFriendly: boolean;
        spiceLevel: number;
        allergens: string[];
        rating: number;
      }>;
    }>(`/api/groups/${groupId}/catalog${qs}`, { headers });
  },
  revokeGroupInvite(groupId: string) {
    return requestJson<{ group: GroupOrderViewData; inviteToken: string }>(
      `/api/groups/${groupId}/revoke-invite`,
      { method: 'POST' },
    );
  },
  cancelGroup(groupId: string) {
    return requestJson<GroupOrderViewData>(`/api/groups/${groupId}/cancel`, {
      method: 'POST',
    });
  },
};
