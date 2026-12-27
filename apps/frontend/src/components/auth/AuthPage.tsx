import * as React from 'react';
import {
  CANONICAL_ALLERGENS,
  DIETS,
  SUPPORTED_CITIES,
  type AuthResponse,
  type Diet,
  type SupportedCity,
} from '@twiggy/shared';
import { Eye, EyeOff, Loader2, Sparkles, ShieldCheck, UtensilsCrossed } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, ApiClientError } from '@/lib/api';
import { DIET_LABELS } from '@/lib/format';
import { cn } from '@/lib/utils';

interface AuthPageProps {
  onAuthenticated: (auth: AuthResponse) => void;
}

export function AuthPage({ onAuthenticated }: AuthPageProps) {
  const [mode, setMode] = React.useState<'login' | 'signup'>('login');
  const [name, setName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const [city, setCity] = React.useState<SupportedCity>('Bengaluru');
  const [diet, setDiet] = React.useState<Diet>('veg');
  const [allergens, setAllergens] = React.useState<string[]>([]);
  const [budget, setBudget] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }
    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Please enter your name.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await api.login({ email: email.trim(), password });
        onAuthenticated(res);
      } else {
        const parsedBudget = budget.trim() ? Number(budget) : undefined;
        if (parsedBudget !== undefined && (!Number.isFinite(parsedBudget) || parsedBudget <= 0)) {
          setError('Please enter a valid positive default budget in rupees.');
          setSubmitting(false);
          return;
        }
        const res = await api.signup({
          name: name.trim(),
          email: email.trim(),
          password,
          city,
          diet,
          allergens,
          defaultBudget: parsedBudget,
        });
        onAuthenticated(res);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#fafaf9] flex flex-col lg:flex-row">
      {/* Left branding panel */}
      <section className="flex flex-col justify-between bg-stone-900 px-8 py-10 text-white lg:w-[44%] lg:px-14 lg:py-14">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-600 text-white shadow-xs">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <span className="text-lg font-bold tracking-tight">Twiggy Genie</span>
            <p className="text-xs text-stone-400">AI Food Ordering over MCP</p>
          </div>
        </div>

        <div className="my-10 max-w-md lg:my-0">
          <h1 className="text-3xl font-bold leading-tight tracking-tight lg:text-4xl">
            Tell Genie what you&apos;re craving.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-stone-300">
            Natural-language food discovery backed by real catalogue data, strict dietary and
            allergen enforcement, transparent order previews, and live MCP tool execution.
          </p>

          <div className="mt-8 space-y-3 text-sm text-stone-200">
            <div className="flex items-start gap-3">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-orange-400" />
              <span>Hard dietary, allergen, and budget guardrails enforced server-side.</span>
            </div>
            <div className="flex items-start gap-3">
              <UtensilsCrossed className="mt-0.5 h-4 w-4 shrink-0 text-orange-400" />
              <span>120 restaurants &amp; 3,000 dishes across 6 Indian cities.</span>
            </div>
          </div>
        </div>

        <p className="text-xs text-stone-500">
          Simulated food-ordering environment · No real payments are charged.
        </p>
      </section>

      {/* Right auth form */}
      <section className="flex flex-1 items-center justify-center px-6 py-10 lg:px-12">
        <div className="w-full max-w-md">
          <div className="mb-6 flex rounded-lg border border-stone-200 bg-stone-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={cn(
                'flex-1 rounded-md py-2 text-sm font-medium transition-colors cursor-pointer',
                mode === 'login'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900',
              )}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={cn(
                'flex-1 rounded-md py-2 text-sm font-medium transition-colors cursor-pointer',
                mode === 'signup'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900',
              )}
            >
              Create account
            </button>
          </div>

          <h2 className="text-xl font-semibold text-stone-900">
            {mode === 'login' ? 'Welcome back' : 'Set up your Genie profile'}
          </h2>
          <p className="mt-1 text-sm text-stone-500">
            {mode === 'login'
              ? 'Sign in to access your conversations, cart, and order history.'
              : 'Your dietary and allergen settings are enforced on every recommendation.'}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="mb-1.5 block text-xs font-medium text-stone-700">
                  Full name
                </label>
                <Input
                  id="auth-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aarav Sharma"
                  autoComplete="name"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-xs font-medium text-stone-700">
                Email address
              </label>
              <Input
                id="auth-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="mb-1.5 block text-xs font-medium text-stone-700">
                Password
              </label>
              <div className="relative">
                <Input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter your password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {mode === 'signup' && (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="auth-city" className="mb-1.5 block text-xs font-medium text-stone-700">
                      City
                    </label>
                    <select
                      id="auth-city"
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
                    <label htmlFor="auth-diet" className="mb-1.5 block text-xs font-medium text-stone-700">
                      Diet preference
                    </label>
                    <select
                      id="auth-diet"
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as Diet)}
                      className="h-10 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm text-stone-900"
                    >
                      {DIETS.map((d) => (
                        <option key={d} value={d}>
                          {DIET_LABELS[d]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-xs font-medium text-stone-700">
                    Allergens to exclude (optional)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {CANONICAL_ALLERGENS.map((item) => {
                      const active = allergens.includes(item);
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => toggleAllergen(item)}
                          className={cn(
                            'rounded-full border px-2.5 py-1 text-xs font-medium capitalize transition-colors cursor-pointer',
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

                <div>
                  <label htmlFor="auth-budget" className="mb-1.5 block text-xs font-medium text-stone-700">
                    Default budget in ₹ (optional)
                  </label>
                  <Input
                    id="auth-budget"
                    type="number"
                    min="1"
                    step="1"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    placeholder="e.g. 500"
                  />
                </div>
              </>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700"
              >
                {error}
              </div>
            )}

            <Button type="submit" className="w-full" size="lg" disabled={submitting}>
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {mode === 'login' ? 'Sign in to Twiggy Genie' : 'Create account & start ordering'}
            </Button>
          </form>
        </div>
      </section>
    </div>
  );
}
