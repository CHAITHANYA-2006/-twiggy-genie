import type { ProfileResponse, UpdateProfileInput } from './schemas/profile.js';
import type {
  AddToCartInput,
  CancelOrderInput,
  CartView,
  MenuFilterInput,
  MenuResponse,
  OrderPreviewResponse,
  OrderSummary,
  OrderView,
  PlaceOrderInput,
  PreviewOrderInput,
  ReplaceCartItemsInput,
  SearchRestaurantsInput,
  SearchRestaurantsResponse,
  UpdateCartItemInput,
} from './schemas/commerce.js';

/**
 * Shared service interfaces consumed by REST routes, MCP tools, and the AI agent.
 */
export interface IProfileService {
  getProfileByUserId(userId: string): Promise<ProfileResponse>;
  updateProfileByUserId(
    userId: string,
    input: UpdateProfileInput,
  ): Promise<ProfileResponse>;
}

export interface ICatalogService {
  searchRestaurants(
    userId: string,
    input: SearchRestaurantsInput,
  ): Promise<SearchRestaurantsResponse>;
  getRestaurantMenu(
    userId: string,
    restaurantId: string,
    filters?: Partial<MenuFilterInput>,
  ): Promise<MenuResponse>;
}

export interface ICartService {
  getCart(userId: string, extraAllergens?: string[]): Promise<CartView>;
  addItem(userId: string, input: AddToCartInput): Promise<CartView>;
  setItemQuantity(
    userId: string,
    dishId: string,
    input: UpdateCartItemInput,
  ): Promise<CartView>;
  removeItem(userId: string, dishId: string): Promise<CartView>;
  replaceItems(userId: string, input: ReplaceCartItemsInput): Promise<CartView>;
  clearCart(userId: string): Promise<CartView>;
}

export interface IOrderService {
  previewOrder(
    userId: string,
    input?: PreviewOrderInput,
  ): Promise<OrderPreviewResponse>;
  placeOrder(userId: string, input: PlaceOrderInput): Promise<OrderView>;
  listOrders(userId: string): Promise<OrderSummary[]>;
  getOrder(userId: string, orderId: string): Promise<OrderView>;
  cancelOrder(
    userId: string,
    orderId: string,
    input?: CancelOrderInput,
  ): Promise<OrderView>;
}
