import * as React from 'react';
import { Loader2, Sparkles, Trash2, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api, ApiClientError, type GroupOrderViewData } from '@/lib/api';
import { DIET_LABELS, formatInr } from '@/lib/format';

const ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'];

interface GroupJoinPageProps {
  inviteToken: string;
}

/**
 * Isolated guest group-ordering view reached via `?groupInvite=tgg_...`.
 * Guests never see the owner's profile, address, orders, or conversations,
 * and can never place or cancel the owner's order.
 */
export function GroupJoinPage({ inviteToken }: GroupJoinPageProps) {
  const [name, setName] = React.useState('');
  const [diet, setDiet] = React.useState<'veg' | 'jain' | 'eggetarian' | 'nonveg'>('veg');
  const [allergens, setAllergens] = React.useState<string[]>([]);
  const [participantToken, setParticipantToken] = React.useState<string | null>(null);
  const [group, setGroup] = React.useState<GroupOrderViewData | null>(null);

  const [dishId, setDishId] = React.useState('');
  const [qty, setQty] = React.useState(1);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
    );
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.joinGroup(inviteToken, {
        displayName: name.trim(),
        diet,
        allergens,
      });
      setParticipantToken(res.participantToken);
      setGroup(res.group);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to join this group order.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!group || !participantToken || !dishId.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.setGroupItem(
        group.id,
        dishId.trim().toUpperCase(),
        qty,
        participantToken,
      );
      setGroup(updated);
      setDishId('');
      setQty(1);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add item.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (targetDishId: string) => {
    if (!group || !participantToken) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.setGroupItem(group.id, targetDishId, 0, participantToken);
      setGroup(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to remove item.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async () => {
    if (!group || !participantToken) return;
    try {
      setGroup(await api.getGroup(group.id, participantToken));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to refresh.');
    }
  };

  return (
    <div className="min-h-screen bg-[#fafaf9] px-4 py-10">
      <div className="mx-auto max-w-xl space-y-5">
        <div className="flex items-center justify-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600 text-white">
            <Sparkles className="h-4 w-4" />
          </div>
          <h1 className="text-lg font-bold text-stone-900">Twiggy Genie · Group Order</h1>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {error}
          </div>
        )}

        {!group ? (
          <Card className="p-6">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-orange-600" />
              <h2 className="text-base font-bold text-stone-900">Join shared cart</h2>
            </div>
            <p className="mt-1 text-xs text-stone-500">
              Enter your dietary preferences so every dish you add is safely checked. Only the group owner can place the final order.
            </p>
            <form onSubmit={handleJoin} className="mt-4 space-y-4">
              <div>
                <label htmlFor="guest-name" className="mb-1 block text-xs font-medium text-stone-700">
                  Your name
                </label>
                <Input
                  id="guest-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Priya"
                />
              </div>
              <div>
                <label htmlFor="guest-diet" className="mb-1 block text-xs font-medium text-stone-700">
                  Diet
                </label>
                <select
                  id="guest-diet"
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as typeof diet)}
                  className="h-9 w-full rounded-md border border-stone-200 bg-white px-3 text-sm"
                >
                  <option value="veg">Vegetarian</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-vegetarian</option>
                </select>
              </div>
              <div>
                <p className="mb-1.5 text-xs font-medium text-stone-700">Allergens to exclude</p>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGENS.map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => toggleAllergen(a)}
                      className={`rounded-full border px-2.5 py-1 text-xs cursor-pointer ${
                        allergens.includes(a)
                          ? 'border-orange-500 bg-orange-50 text-orange-700 font-medium'
                          : 'border-stone-200 bg-white text-stone-600'
                      }`}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              </div>
              <Button type="submit" disabled={busy || !name.trim()} className="w-full">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Join group cart
              </Button>
            </form>
          </Card>
        ) : (
          <Card className="space-y-4 p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-stone-900">{group.title}</h2>
                <p className="text-xs text-stone-500">
                  {group.restaurantName ?? 'Any open restaurant (locks on first item)'} ·{' '}
                  Strictest diet: {DIET_LABELS[group.strictestDiet]}
                </p>
              </div>
              <Badge>{group.status}</Badge>
            </div>

            {group.status === 'open' && (
              <form onSubmit={handleAddItem} className="flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[140px]">
                  <label htmlFor="guest-dish" className="mb-1 block text-[11px] font-medium text-stone-600">
                    Dish ID (e.g. D0001)
                  </label>
                  <Input
                    id="guest-dish"
                    value={dishId}
                    onChange={(e) => setDishId(e.target.value)}
                    placeholder="D0001"
                  />
                </div>
                <div className="w-20">
                  <label htmlFor="guest-qty" className="mb-1 block text-[11px] font-medium text-stone-600">
                    Qty
                  </label>
                  <Input
                    id="guest-qty"
                    type="number"
                    min={1}
                    max={50}
                    value={qty}
                    onChange={(e) => setQty(Number(e.target.value) || 1)}
                  />
                </div>
                <Button type="submit" size="sm" disabled={busy || !dishId.trim()}>
                  Add
                </Button>
              </form>
            )}

            <div className="divide-y divide-stone-100 rounded-lg border border-stone-200">
              {group.items.length === 0 ? (
                <p className="p-4 text-center text-xs text-stone-400">No items in the group cart yet.</p>
              ) : (
                group.items.map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div>
                      <p className="font-medium text-stone-900">
                        {item.quantity}× {item.dishName}
                      </p>
                      <p className="text-[11px] text-stone-500">
                        {item.participantName} · {formatInr(item.lineTotalRupees)}
                      </p>
                    </div>
                    {group.status === 'open' && item.participantId === group.myParticipantId && (
                      <button
                        type="button"
                        onClick={() => void handleRemove(item.dishId)}
                        className="rounded p-1 text-stone-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                        aria-label={`Remove ${item.dishName}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="flex items-center justify-between border-t border-stone-100 pt-3">
              <p className="text-sm font-bold text-stone-900">
                Group total: {formatInr(group.totalRupees)}
              </p>
              <Button size="sm" variant="outline" onClick={() => void handleRefresh()}>
                Refresh
              </Button>
            </div>
            <p className="text-[11px] text-stone-400">
              Guest access is isolated to your own items. Only the group owner can preview and confirm checkout.
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}
