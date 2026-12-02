import { expect, it, vi } from 'vitest';

it('keeps an explicit guest query anonymous while a Rainbow member is signed in', async () => {
  const origin = 'https://rainbow-fixture.example.invalid';
  const guestKey = 'sb_publishable_fixture';
  const user = { id: 'rainbow-fixture-member', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = `e30.${btoa(JSON.stringify({ sub: user.id, exp: expiresAt }))}.sig`;
  vi.stubEnv('VITE_SUPABASE_URL', origin);
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', guestKey);
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  localStorage.setItem('rc-auth', JSON.stringify({ user, access_token: token,
    refresh_token: 'fictional-refresh', token_type: 'bearer', expires_at: expiresAt, expires_in: 3600 }));

  const calls: Array<[string, string | null]> = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push([request.url, request.headers.get('Authorization')]);
    return Response.json({ code: 'PGRST303', message: 'JWT expired' }, { status: 401 });
  });
  try {
    const { supabase } = await import('@/integrations/supabase/client');
    try {
      expect((await supabase.auth.getSession()).data.session?.user.id).toBe(user.id);
      const query = supabase.from('accounts').select('id');
      const result = await query.setHeader('Authorization', `Bearer ${guestKey}`);
      expect(result.status).toBe(401);
      expect(calls).toEqual([[`${origin}/rest/v1/accounts?select=id`, `Bearer ${guestKey}`]]);
      expect((await supabase.auth.getSession()).data.session?.user.id).toBe(user.id);
    } finally {
      await supabase.auth.stopAutoRefresh();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
