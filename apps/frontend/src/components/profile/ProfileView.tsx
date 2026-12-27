import * as React from 'react';
import {
  CANONICAL_ALLERGENS,
  DIETS,
  SUPPORTED_CITIES,
  type Diet,
  type ProfileResponse,
  type SupportedCity,
} from '@twiggy/shared';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api, ApiClientError } from '@/lib/api';
import { DIET_LABELS } from '@/lib/format';
import { cn } from '@/lib/utils';

interface ProfileViewProps {
  profile: ProfileResponse;
  onProfileUpdated: (profile: ProfileResponse) => void;
}

export function ProfileView({ profile, onProfileUpdated }: ProfileViewProps) {
  const [name, setName] = React.useState(profile.name);
  const [city, setCity] = React.useState<SupportedCity>(profile.city);
  const [deliveryAddress, setDeliveryAddress] = React.useState(
    profile.deliveryAddress ?? '',
  );
  const [diet, setDiet] = React.useState<Diet>(profile.diet);
  const [allergens, setAllergens] = React.useState<string[]>(profile.allergens);
  const [budget, setBudget] = React.useState(
    profile.defaultBudget !== null ? String(profile.defaultBudget) : '',
  );
  const [lat, setLat] = React.useState(String(profile.lat));
  const [lng, setLng] = React.useState(String(profile.lng));
  const [saving, setSaving] = React.useState(false);
  const [savedBanner, setSavedBanner] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setName(profile.name);
    setCity(profile.city);
    setDeliveryAddress(profile.deliveryAddress ?? '');
    setDiet(profile.diet);
    setAllergens(profile.allergens);
    setBudget(profile.defaultBudget !== null ? String(profile.defaultBudget) : '');
    setLat(String(profile.lat));
    setLng(String(profile.lng));
  }, [profile]);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedBanner(false);

    const parsedBudget = budget.trim() ? Number(budget) : null;
    if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget <= 0)) {
      setError('Default budget must be a positive number in rupees.');
      return;
    }

    const cityChanged = city !== profile.city;
    const latChanged = Number(lat) !== profile.lat;
    const lngChanged = Number(lng) !== profile.lng;

    const payload: Parameters<typeof api.updateProfile>[0] = {
      name: name.trim(),
      city,
      deliveryAddress: deliveryAddress.trim() || null,
      diet,
      allergens,
      defaultBudget: parsedBudget,
    };

    // Only send explicit lat/lng when user edited them, so changing city applies deterministic defaults.
    if (!cityChanged && (latChanged || lngChanged)) {
      const parsedLat = Number(lat);
      const parsedLng = Number(lng);
      if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
        setError('Please enter valid numeric coordinates.');
        return;
      }
      payload.lat = parsedLat;
      payload.lng = parsedLng;
    }

    setSaving(true);
    try {
      const updated = await api.updateProfile(payload);
      onProfileUpdated(updated);
      setSavedBanner(true);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to save profile.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#fafaf9] px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-2xl">
        <h2 className="text-xl font-bold text-stone-900">Profile &amp; Safety Preferences</h2>
        <p className="mt-1 text-xs text-stone-500">
          Your diet, allergens, and delivery address are enforced server-side on every MCP tool call.
          Updating safety or address settings invalidates any pending order preview.
        </p>

        <Card className="mt-6 p-6">
          <form onSubmit={handleSave} className="space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="prof-name" className="mb-1.5 block text-xs font-medium text-stone-700">
                  Full name
                </label>
                <Input
                  id="prof-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor="prof-email" className="mb-1.5 block text-xs font-medium text-stone-700">
                  Email
                </label>
                <Input
                  id="prof-email"
                  value={profile.email ?? 'Evaluation account'}
                  disabled
                  className="bg-stone-50 text-stone-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="prof-city" className="mb-1.5 block text-xs font-medium text-stone-700">
                  City
                </label>
                <select
                  id="prof-city"
                  value={city}
                  onChange={(e) => setCity(e.target.value as SupportedCity)}
                  className="h-10 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm text-stone-900"
                >
                  {SUPPORTED_CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prof-budget" className="mb-1.5 block text-xs font-medium text-stone-700">
                  Default budget (₹)
                </label>
                <Input
                  id="prof-budget"
                  type="number"
                  min="1"
                  step="1"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  placeholder="Optional"
                />
              </div>
            </div>

            <div>
              <label htmlFor="prof-address" className="mb-1.5 block text-xs font-medium text-stone-700">
                Delivery address
              </label>
              <Input
                id="prof-address"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="Street, area, landmark"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="prof-lat" className="mb-1.5 block text-xs font-medium text-stone-700">
                  Latitude
                </label>
                <Input
                  id="prof-lat"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="prof-lng" className="mb-1.5 block text-xs font-medium text-stone-700">
                  Longitude
                </label>
                <Input
                  id="prof-lng"
                  value={lng}
                  onChange={(e) => setLng(e.target.value)}
                />
              </div>
            </div>

            <div>
              <span className="mb-2 block text-xs font-medium text-stone-700">
                Dietary preference
              </span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {DIETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDiet(d)}
                    className={cn(
                      'rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer',
                      diet === d
                        ? 'border-orange-400 bg-orange-50 text-orange-800'
                        : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50',
                    )}
                  >
                    {DIET_LABELS[d]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="mb-2 block text-xs font-medium text-stone-700">
                Saved allergen exclusions
              </span>
              <div className="flex flex-wrap gap-2">
                {CANONICAL_ALLERGENS.map((item) => {
                  const active = allergens.includes(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => toggleAllergen(item)}
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-xs font-medium capitalize transition-colors cursor-pointer',
                        active
                          ? 'border-orange-300 bg-orange-50 text-orange-800'
                          : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50',
                      )}
                    >
                      {item.replace('_', ' ')}
                    </button>
                  );
                })}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
              >
                {error}
              </div>
            )}

            {savedBanner && (
              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                <Check className="h-4 w-4" />
                Profile saved and applied to future recommendations.
              </div>
            )}

            <div className="flex justify-end">
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Save changes
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
