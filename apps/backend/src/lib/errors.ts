import type { ErrorCode } from '@twiggy/shared';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: unknown;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(400, 'VALIDATION_ERROR', message, details);
  }

  static unauthorized(message = 'Authentication required'): AppError {
    return new AppError(401, 'UNAUTHORIZED', message);
  }

  static forbidden(message = 'Access denied'): AppError {
    return new AppError(403, 'FORBIDDEN', message);
  }

  static notFound(message = 'Resource not found'): AppError {
    return new AppError(404, 'NOT_FOUND', message);
  }

  static conflict(message: string, details?: unknown): AppError {
    return new AppError(409, 'CONFLICT', message, details);
  }

  static rateLimited(message = 'Too many requests, please retry later'): AppError {
    return new AppError(429, 'RATE_LIMITED', message);
  }

  static allergenConflict(message: string, details?: unknown): AppError {
    return new AppError(422, 'ALLERGEN_CONFLICT', message, details);
  }

  static dietViolation(message: string, details?: unknown): AppError {
    return new AppError(422, 'DIET_VIOLATION', message, details);
  }

  static budgetExceeded(message: string, details?: unknown): AppError {
    return new AppError(422, 'BUDGET_EXCEEDED', message, details);
  }

  static etaExceeded(message: string, details?: unknown): AppError {
    return new AppError(422, 'ETA_EXCEEDED', message, details);
  }

  static restaurantClosed(message: string, details?: unknown): AppError {
    return new AppError(409, 'RESTAURANT_CLOSED', message, details);
  }

  static invalidQuantity(message: string, details?: unknown): AppError {
    return new AppError(400, 'INVALID_QUANTITY', message, details);
  }

  static invalidConfirmation(message: string, details?: unknown): AppError {
    return new AppError(400, 'INVALID_CONFIRMATION', message, details);
  }

  static confirmationExpired(message: string, details?: unknown): AppError {
    return new AppError(409, 'CONFIRMATION_EXPIRED', message, details);
  }

  static cartChanged(message: string, details?: unknown): AppError {
    return new AppError(409, 'CART_CHANGED', message, details);
  }

  static cartRestaurantConflict(message: string, details?: unknown): AppError {
    return new AppError(409, 'CART_RESTAURANT_CONFLICT', message, details);
  }

  static highValueConfirmationRequired(message: string, details?: unknown): AppError {
    return new AppError(409, 'HIGH_VALUE_CONFIRMATION_REQUIRED', message, details);
  }

  static orderNotFound(message = 'Order not found'): AppError {
    return new AppError(404, 'ORDER_NOT_FOUND', message);
  }

  static cancellationNotAllowed(message: string, details?: unknown): AppError {
    return new AppError(409, 'CANCELLATION_NOT_ALLOWED', message, details);
  }
}
