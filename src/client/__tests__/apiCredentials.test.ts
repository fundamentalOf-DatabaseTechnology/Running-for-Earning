import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * KAN-6 BUG FIX (rework 1) — the client and API are cross-origin in every
 * dev setup, so EVERY API fetch must send `credentials: 'include'` or the
 * httpOnly session cookie is never attached (GET /api/profile answered 401
 * -> em-dash balance, "Could not load your point history", missing email).
 * These tests pin that contract for all three client API modules.
 */

const fetchMock = vi.fn(async () =>
  ({
    ok: true,
    status: 200,
    json: async () => ({}),
  }) as unknown as Response,
);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('client API modules send credentials: include', () => {
  it('auth/api.ts — login, register, logout and me all include credentials', async () => {
    const auth = await import('../auth/api');
    await auth.loginRequest('a@b.dev', 'Str0ngPass1');
    await auth.registerRequest('a@b.dev', 'Str0ngPass1');
    await auth.logoutRequest();
    await auth.fetchCurrentUser();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const call of fetchMock.mock.calls) {
      const [, init] = call as unknown as [string, RequestInit];
      expect(init?.credentials).toBe('include');
    }
  });

  it('onboarding/api.ts — fetchUser and submitOnboarding include credentials', async () => {
    const onboarding = await import('../onboarding/api');
    await onboarding.fetchUser(1);
    await onboarding.submitOnboarding({
      id: 1,
      displayName: 'Runner',
      dateOfBirth: '1990-01-01',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const [, init] = call as unknown as [string, RequestInit];
      expect(init?.credentials).toBe('include');
    }
  });

  it('dashboard/api.ts — fetchProfile includes credentials', async () => {
    fetchMock.mockImplementationOnce(async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          user: { id: 1, display_name: 'R', gender: null, date_of_birth: null, weight_kg: null, height_cm: null, weekly_goal_km: null, is_onboarded: true, email: 'a@b.dev', created_at: '' },
          balance: 0,
          ledger: [],
          expiring_soon: null,
        }),
      }) as unknown as Response,
    );
    const dashboard = await import('../dashboard/api');
    await dashboard.fetchProfile();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init?.credentials).toBe('include');
  });
});
