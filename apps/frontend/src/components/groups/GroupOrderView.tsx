import * as React from 'react';
import {
  Check,
  Copy,
  Loader2,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api, ApiClientError, type GroupOrderViewData } from '@/lib/api';
import { DIET_LABELS, formatInr } from '@/lib/format';

interface GroupOrderViewProps {
  onSentToCart: () => Promise<void>;
  onRequestPreview: () => void;
}

export function GroupOrderView({
  onSentToCart,
  onRequestPreview,
}: GroupOrderViewProps) {
  const [groups, setGroups] = React.useState<GroupOrderViewData[]>([]);
  const [selected, setSelected] = React.useState<GroupOrderViewData | null>(null);
  const [inviteLink, setInviteLink] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);

  const [newTitle, setNewTitle] = React.useState('Team Lunch');
  const [searchQuery, setSearchQuery] = React.useState('');
  const [catalogDishes, setCatalogDishes] = React.useState<
    Array<{
      dishId: string;
      dishName: string;
      restaurantName: string;
      priceRupees: number;
      vegType: string;
      allergens: string[];
      rating: number;
    }>
  >([]);
  const [searching, setSearching] = React.useState(false);

  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const loadGroups = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listGroups();
      setGroups(res.groups);
      if (selected) {
        const refreshed = res.groups.find((g) => g.id === selected.id) ?? null;
        setSelected(refreshed);
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to load group orders.',
      );
    } finally {
      setLoading(false);
    }
  }, [selected]);

  React.useEffect(() => {
    void loadGroups();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.createGroup({ title: newTitle.trim() || 'Group Order' });
      const link = `${window.location.origin}/?groupInvite=${encodeURIComponent(res.inviteToken)}`;
      setInviteLink(link);
      setSelected(res.group);
      setGroups((prev) => [res.group, ...prev]);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to create group order.');
    } finally {
      setBusy(false);
    }
  };

  const loadCatalog = React.useCallback(async (groupId: string, q: string) => {
    setSearching(true);
    try {
      const res = await api.searchGroupCatalog(groupId, q);
      setCatalogDishes(res.dishes.slice(0, 8));
    } catch {
      setCatalogDishes([]);
    } finally {
      setSearching(false);
    }
  }, []);

  React.useEffect(() => {
    if (selected?.status === 'open') {
      void loadCatalog(selected.id, searchQuery);
    } else {
      setCatalogDishes([]);
    }
  }, [selected?.id, selected?.status, selected?.restaurantId, searchQuery, loadCatalog]);

  const handleAddCatalogDish = async (dishId: string) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    const existing = selected.items.find(
      (i) => i.participantId === selected.myParticipantId && i.dishId === dishId,
    );
    try {
      const updated = await api.setGroupItem(
        selected.id,
        dishId,
        (existing?.quantity ?? 0) + 1,
      );
      setSelected(updated);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add dish.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvite = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.revokeGroupInvite(selected.id);
      setSelected(res.group);
      setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
      setInviteLink(
        `${window.location.origin}/?groupInvite=${encodeURIComponent(res.inviteToken)}`,
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to rotate invite link.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveItem = async (dishId: string) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.setGroupItem(selected.id, dishId, 0);
      setSelected(updated);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to remove dish.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckoutToCart = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.checkoutGroupToCart(selected.id, selected.version, false);
      setSelected(res.group);
      setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
      await onSentToCart();
      onRequestPreview();
    } catch (err) {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        /personal cart already has items/i.test(err.message)
      ) {
        const ok = window.confirm(
          'Your personal cart already has items. Replace it with this group order?',
        );
        if (ok) {
          try {
            const res = await api.checkoutGroupToCart(selected.id, selected.version, true);
            setSelected(res.group);
            setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
            await onSentToCart();
            onRequestPreview();
          } catch (inner) {
            setError(
              inner instanceof ApiClientError
                ? inner.message
                : 'Unable to send group order to cart.',
            );
          }
        }
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to send group order to cart.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.cancelGroup(selected.id);
      setSelected(updated);
      setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to cancel group order.');
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures.
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#fafaf9] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-stone-900">Group Ordering</h2>
            <p className="mt-0.5 text-xs text-stone-500">
              Share an expiring link so guests can add their own safe dishes. Only you can preview and confirm checkout.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadGroups()} disabled={loading}>
            <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
            Refresh
          </Button>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {error}
          </div>
        )}

        <Card className="p-4">
          <form onSubmit={handleCreate} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[200px] flex-1">
              <label className="mb-1 block text-xs font-medium text-stone-700" htmlFor="group-title">
                New group session title
              </label>
              <Input
                id="group-title"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Office Lunch"
              />
            </div>
            <Button type="submit" disabled={busy}>
              <Plus className="h-4 w-4" />
              Create shareable link
            </Button>
          </form>

          {inviteLink && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-orange-200 bg-orange-50 p-2.5 text-xs">
              <code className="truncate font-mono text-[11px] text-orange-900">{inviteLink}</code>
              <Button size="sm" variant="outline" onClick={() => void copyLink()} className="h-7 shrink-0">
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </div>
          )}
        </Card>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            {groups.length === 0 ? (
              <Card className="p-8 text-center text-xs text-stone-500">
                <Users className="mx-auto mb-2 h-8 w-8 text-stone-300" />
                No group orders yet. Create one above to get a shareable link.
              </Card>
            ) : (
              groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelected(g)}
                  className={`w-full rounded-xl border bg-white p-3.5 text-left transition-colors cursor-pointer ${
                    selected?.id === g.id
                      ? 'border-orange-400 ring-1 ring-orange-200'
                      : 'border-stone-200 hover:border-stone-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-stone-900">{g.title}</span>
                    <Badge>{g.status}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-stone-500">
                    {g.participants.length}{' '}
                    {g.participants.length === 1 ? 'participant' : 'participants'} ·{' '}
                    {g.itemCount} {g.itemCount === 1 ? 'item' : 'items'} ·{' '}
                    {formatInr(g.totalRupees)}
                  </p>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-7">
            {!selected ? (
              <Card className="p-8 text-center text-xs text-stone-500">
                Select a group order to view participants, items, and checkout.
              </Card>
            ) : (
              <Card className="space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-stone-900">{selected.title}</h3>
                    <p className="text-xs text-stone-500">
                      {selected.restaurantName ?? 'No restaurant selected yet'} · v{selected.version}
                    </p>
                  </div>
                  <Badge>{selected.status}</Badge>
                </div>

                <div className="rounded-lg bg-stone-50 p-3 text-xs">
                  <p className="font-semibold text-stone-700">
                    Participants ({selected.participants.length}) · Strictest diet:{' '}
                    {DIET_LABELS[selected.strictestDiet]}
                  </p>
                  <p className="mt-1 text-stone-500">
                    Combined allergens:{' '}
                    {selected.combinedAllergens.length > 0
                      ? selected.combinedAllergens.join(', ')
                      : 'none'}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selected.participants.map((p) => (
                      <Badge key={p.id} className="text-[10px]">
                        {p.displayName} ({p.diet})
                      </Badge>
                    ))}
                  </div>
                </div>

                {selected.status === 'open' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-medium text-stone-600" htmlFor="grp-search">
                        Search eligible dishes {selected.restaurantName ? `at ${selected.restaurantName}` : ''}
                      </label>
                      {selected.isOwner && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeInvite()}
                          disabled={busy}
                          className="text-[11px] font-medium text-orange-700 hover:underline cursor-pointer"
                        >
                          Rotate invite link
                        </button>
                      )}
                    </div>
                    <Input
                      id="grp-search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search dish, cuisine, or restaurant (e.g. dosa, biryani)…"
                    />
                    {searching ? (
                      <p className="text-[11px] text-stone-400">Searching…</p>
                    ) : catalogDishes.length > 0 ? (
                      <div className="max-h-48 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200 bg-white">
                        {catalogDishes.map((d) => (
                          <div key={d.dishId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                            <div className="min-w-0">
                              <p className="truncate font-medium text-stone-900">{d.dishName}</p>
                              <p className="truncate text-[11px] text-stone-500">
                                {d.restaurantName} · {formatInr(d.priceRupees)} · ★{d.rating}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleAddCatalogDish(d.dishId)}
                              className="h-7 shrink-0"
                            >
                              <Plus className="h-3 w-3" />
                              Add
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-stone-400">No matching eligible dishes.</p>
                    )}
                  </div>
                )}

                <div className="divide-y divide-stone-100 rounded-lg border border-stone-200">
                  {selected.items.length === 0 ? (
                    <p className="p-4 text-center text-xs text-stone-400">No items added yet.</p>
                  ) : (
                    selected.items.map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div>
                          <p className="font-medium text-stone-900">
                            {item.quantity}× {item.dishName} ({item.dishId})
                          </p>
                          <p className="text-[11px] text-stone-500">
                            Added by {item.participantName} · {formatInr(item.lineTotalRupees)}
                          </p>
                        </div>
                        {selected.status === 'open' && item.participantId === selected.myParticipantId && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveItem(item.dishId)}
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

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-3">
                  <p className="text-sm font-bold text-stone-900">
                    Group total: {formatInr(selected.totalRupees)}
                  </p>
                  {selected.status === 'open' && selected.isOwner && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void handleCancel()}
                        disabled={busy}
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => void handleCheckoutToCart()}
                        disabled={busy || selected.items.length === 0}
                      >
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShoppingCart className="h-3.5 w-3.5" />}
                        Send to cart &amp; preview
                      </Button>
                    </div>
                  )}
                </div>
              </Card>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
