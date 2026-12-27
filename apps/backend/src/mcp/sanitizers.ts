import type {
  CartView,
  MenuDishView,
  MenuResponse,
  OrderPreviewResponse,
  OrderView,
  SearchRestaurantsResponse,
} from '@twiggy/shared';

/**
 * Allowlisted model-facing projections for catalogue data.
 * Untrusted raw restaurant `description` text is intentionally OMITTED from
 * MCP responses so embedded prompt injections never enter an AI client's context.
 * (Original descriptions remain preserved verbatim in PostgreSQL.)
 */
export function projectDishForMcp(d: MenuDishView) {
  return {
    id: d.id,
    restaurant_id: d.restaurantId,
    name: d.name,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    price_rupees: d.priceRupees,
    prep_minutes: d.prepMinutes,
    rating: d.rating,
    eta_minutes: d.eta.totalEtaMinutes,
    travel_minutes: d.eta.travelMinutes,
    distance_km: d.eta.distanceKm,
    eligible: d.eligibility.eligible,
    ineligibility_reasons: d.eligibility.reasons,
  };
}

export function projectSearchResponseForMcp(res: SearchRestaurantsResponse) {
  return {
    total_restaurants: res.totalRestaurants,
    limit: res.limit,
    offset: res.offset,
    applied_constraints: {
      city: res.appliedConstraints.city,
      diet: res.appliedConstraints.diet,
      effective_allergens: res.appliedConstraints.effectiveAllergens,
      open_only: res.appliedConstraints.openOnly,
      max_budget_rupees: res.appliedConstraints.maxBudgetRupees,
      max_price_rupees: res.appliedConstraints.maxPriceRupees,
      max_eta_minutes: res.appliedConstraints.maxEtaMinutes,
    },
    results: res.results.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      price_band: r.priceBand,
      distance_km: r.distanceKm,
      travel_minutes: r.travelMinutes,
      matching_dish_count: r.matchingDishCount,
      matching_dishes: r.topMatchingDishes.map(projectDishForMcp),
    })),
  };
}

export function projectMenuResponseForMcp(res: MenuResponse) {
  return {
    restaurant: {
      id: res.restaurant.id,
      name: res.restaurant.name,
      city: res.restaurant.city,
      cuisine: res.restaurant.cuisine,
      rating: res.restaurant.rating,
      open_hours: res.restaurant.openHours,
      is_open: res.restaurant.isOpen,
      price_band: res.restaurant.priceBand,
      distance_km: res.restaurant.distanceKm,
      travel_minutes: res.restaurant.travelMinutes,
    },
    warnings: res.warnings,
    total_dishes: res.totalDishes,
    limit: res.limit,
    offset: res.offset,
    dishes: res.dishes.map(projectDishForMcp),
  };
}

export function projectCartForMcp(cart: CartView) {
  return {
    cart_id: cart.id,
    restaurant_id: cart.restaurantId,
    restaurant_name: cart.restaurantName,
    restaurant_is_open: cart.restaurantIsOpen,
    cart_version: cart.version,
    item_count: cart.itemCount,
    items: cart.items.map((item) => ({
      dish_id: item.dishId,
      dish_name: item.dishName,
      quantity: item.quantity,
      unit_price_rupees: item.unitPriceRupees,
      line_total_rupees: item.lineTotalRupees,
      veg_type: item.vegType,
      jain_friendly: item.jainFriendly,
      allergens: item.allergens,
      prep_minutes: item.prepMinutes,
      eligible: item.eligibility.eligible,
      ineligibility_reasons: item.eligibility.reasons,
    })),
    subtotal_rupees: cart.pricing.subtotalRupees,
    delivery_fee_rupees: cart.pricing.deliveryFeeRupees,
    tax_rupees: cart.pricing.taxRupees,
    total_rupees: cart.pricing.totalRupees,
    fee_policy: cart.pricing.feePolicy,
    eta_minutes: cart.eta?.totalEtaMinutes ?? null,
    prep_minutes: cart.eta?.prepMinutes ?? null,
    travel_minutes: cart.eta?.travelMinutes ?? null,
    requires_high_value_confirmation: cart.requiresHighValueConfirmation,
    budget_warnings: cart.budgetWarnings,
    safety_warnings: cart.safetyWarnings,
    availability_warnings: cart.availabilityWarnings,
    active_constraints: cart.activeConstraints
      ? {
          extra_allergens: cart.activeConstraints.extraAllergens ?? [],
          strict_diet: cart.activeConstraints.strictDiet ?? null,
          max_budget_rupees:
            cart.activeConstraints.maxBudgetPaise !== undefined
              ? cart.activeConstraints.maxBudgetPaise / 100
              : null,
          max_eta_minutes: cart.activeConstraints.maxEtaMinutes ?? null,
          jain_only: cart.activeConstraints.jainOnly ?? false,
        }
      : null,
  };
}

export function projectPreviewForMcp(preview: OrderPreviewResponse) {
  return {
    confirmation_id: preview.confirmationId,
    expires_at: preview.expiresAt,
    cart_version: preview.cartVersion,
    restaurant_id: preview.restaurantId,
    restaurant_name: preview.restaurantName,
    items: preview.items.map((item) => ({
      dish_id: item.dishId,
      dish_name: item.dishName,
      quantity: item.quantity,
      unit_price_rupees: item.unitPriceRupees,
      line_total_rupees: item.lineTotalRupees,
    })),
    subtotal_rupees: preview.pricing.subtotalRupees,
    delivery_fee_rupees: preview.pricing.deliveryFeeRupees,
    tax_rupees: preview.pricing.taxRupees,
    total_payable_rupees: preview.pricing.totalRupees,
    fee_policy: preview.pricing.feePolicy,
    delivery_address: preview.deliveryAddress,
    eta_minutes: preview.eta.totalEtaMinutes,
    prep_minutes: preview.eta.prepMinutes,
    travel_minutes: preview.eta.travelMinutes,
    distance_km: preview.eta.distanceKm,
    strict_budget_rupees: preview.strictBudgetRupees,
    max_eta_minutes: preview.maxEtaMinutes,
    effective_allergens: preview.effectiveAllergens,
    budget_warnings: preview.budgetWarnings,
    requires_profile_budget_override: preview.budgetWarnings.some(
      (w) => w.type === 'PROFILE_BUDGET_EXCEEDED',
    ),
    requires_high_value_confirmation: preview.requiresHighValueConfirmation,
    additional_confirmations: preview.additionalConfirmations,
    next_step:
      'Show this summary (items, total payable, ETA, delivery address, and any warnings) to the user and obtain explicit approval before calling place_order with confirmation_id.',
  };
}

export function projectOrderForMcp(order: OrderView) {
  return {
    order_id: order.id,
    order_number: order.orderNumber,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    status: order.status,
    items: order.items.map((i) => ({
      dish_id: i.dishId,
      dish_name: i.dishName,
      quantity: i.quantity,
      unit_price_rupees: i.unitPriceRupees,
      line_total_rupees: i.lineTotalRupees,
    })),
    total_rupees: order.pricing.totalRupees,
    delivery_address: order.deliveryAddress,
    eta_minutes: order.etaMinutes,
    placed_at: order.placedAt,
    updated_at: order.updatedAt,
    cancelled_at: order.cancelledAt,
    cancellation_reason: order.cancellationReason,
    status_history: order.statusHistory.map((ev) => ({
      from_status: ev.fromStatus,
      to_status: ev.toStatus,
      note: ev.note,
      created_at: ev.createdAt,
    })),
  };
}
