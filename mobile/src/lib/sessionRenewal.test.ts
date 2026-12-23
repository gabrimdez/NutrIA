import { beforeEach, describe, expect, it, vi } from 'vitest';

const secure = new Map<string, string>();
const plain = new Map<string, string>();

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('./appEnv', () => ({ getApiBaseUrl: () => 'https://api.test' }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void secure.set(key, value),
  deleteItemAsync: async (key: string) => void secure.delete(key),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => plain.get(key) ?? null,
    setItem: async (key: string, value: string) => void plain.set(key, value),
    removeItem: async (key: string) => void plain.delete(key),
    multiRemove: async (keys: string[]) => keys.forEach((key) => plain.delete(key)),
  },
}));

const USER = { id: 'u1', email: 'prueba@example.com' };
const MINUTE = 60_000;

function jwt(name: string, expiresInMs: number): string {
  const claims = { sub: name, email: 'peña+?>@example.com', exp: Math.floor((Date.now() + expiresInMs) / 1000) };
  const ascii = JSON.stringify(claims).replace(/ñ/g, '\\u00f1');
  const payload = Buffer.from(ascii).toString('base64url');
  return `h.${payload}.${name}`;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const rejected = () => json(401, { detail: 'Sesion expirada. Inicia sesion de nuevo.' });

type Handler = (call: { path: string; token: string | null; body: any }) => Response | Promise<Response>;

/** Servidor falso: apunta cada petición y contesta con `handler`. */
function serve(handler: Handler): string[] {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace('https://api.test/api/v1', '');
    calls.push(path);
    const auth = (init.headers as Record<string, string>).Authorization;
    return handler({
      path,
      token: auth ? auth.replace('Bearer ', '') : null,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
  });
  return calls;
}

/** Módulos recién cargados con una sesión guardada en el móvil, como al abrir la app. */
async function openApp(accessToken: string) {
  vi.resetModules();
  secure.clear();
  plain.clear();
  const { saveAuth } = await import('./authStorage');
  const { useAuthStore } = await import('../store/authStore');
  const lib = await import('./api');
  const photo = await import('./photoAnalysisApi');
  await saveAuth(accessToken, USER, 'renovacion-1');
  useAuthStore.getState().setAuth(accessToken, USER, 'renovacion-1');
  return { ...lib, ...photo, auth: () => useAuthStore.getState() };
}

describe('renovación de la sesión', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal('atob', undefined);
  });

  it('renueva antes de enviar la foto si el token ya ha caducado', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    const fresh = jwt('nuevo', 15 * MINUTE);
    const calls = serve(({ path, token }) => {
      if (path === '/auth/refresh') return json(200, { access_token: fresh, refresh_token: 'renovacion-2', user: USER });
      return token === fresh ? json(200, { meal_name: 'Plato' }) : rejected();
    });

    expect(await app.analyzeMealPhoto('foto', 'image/jpeg')).toEqual({ meal_name: 'Plato' });
    expect(calls).toEqual(['/auth/refresh', '/foods/analyze-photo']);
  });

  it('conserva la sesión si el servidor falla al renovar, y se recupera después', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    const fresh = jwt('nuevo', 15 * MINUTE);
    let serverUp = false;
    serve(({ path }) => {
      if (!serverUp) return json(503, { detail: 'caido' });
      if (path === '/auth/refresh') return json(200, { access_token: fresh, refresh_token: 'renovacion-2', user: USER });
      return json(200, { ok: true });
    });

    await expect(app.api.post('/api/v1/progress/weight', {})).rejects.toMatchObject({ status: 503 });
    expect(app.auth().session).not.toBeNull();
    expect(secure.get('nutriforce_refresh_token')).toBe('renovacion-1');

    serverUp = true;
    expect(await app.api.post('/api/v1/progress/weight', {})).toEqual({ ok: true });
  });

  it('repite la renovación si se corta la conexión', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    let attempts = 0;
    serve(({ path }) => {
      if (path !== '/auth/refresh') return json(200, { ok: true });
      attempts += 1;
      if (attempts === 1) throw new TypeError('Network request failed');
      return json(200, { access_token: jwt('nuevo', 15 * MINUTE), refresh_token: 'renovacion-2', user: USER });
    });

    expect(await app.api.get('/api/v1/me/profile')).toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  it('pide entrar de nuevo solo cuando el servidor rechaza la sesión', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    serve(() => rejected());

    await expect(app.analyzeMealPhoto('foto', 'image/jpeg')).rejects.toThrow('Tu sesión ha caducado');
    expect(app.auth()).toMatchObject({ session: null, sessionExpired: true });
    expect(secure.size).toBe(0);
  });

  it('comprueba la sesión antes de abrir la cámara', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    serve(() => rejected());

    expect(await app.ensureSession()).toBe(false);
    expect(app.auth().sessionExpired).toBe(true);
  });

  it('no bloquea la cámara si el servidor tarda en contestar', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    serve(() => new Promise<Response>(() => {}));

    expect(await app.ensureSession(10)).toBe(true);
    expect(app.auth().session).not.toBeNull();
  });

  it('renueva una sola vez aunque varias pantallas reciban el rechazo a destiempo', async () => {
    // El móvil cree que el token vale, pero el servidor ya no lo acepta.
    const app = await openApp(jwt('viejo', 15 * MINUTE));
    const fresh = jwt('nuevo', 15 * MINUTE);
    const calls = serve(async ({ path, token }) => {
      if (path === '/auth/refresh') return json(200, { access_token: fresh, refresh_token: 'renovacion-2', user: USER });
      if (token === fresh) return json(200, { ok: true });
      if (path === '/lento') await new Promise((resolve) => setTimeout(resolve, 30));
      return rejected();
    });

    await Promise.all([app.api.get('/api/v1/rapido'), app.api.get('/api/v1/lento')]);
    expect(calls.filter((path) => path === '/auth/refresh')).toHaveLength(1);
  });

  it('espera a la sesión guardada si una pantalla pide datos al abrir la app', async () => {
    const token = jwt('vale', 15 * MINUTE);
    const app = await openApp(token);
    const { useAuthStore } = await import('../store/authStore');
    useAuthStore.setState({ session: null, isLoading: true });
    const calls = serve(() => json(200, { ok: true }));

    const pending = app.api.get('/api/v1/me/profile');
    await Promise.resolve();
    expect(calls).toEqual([]);

    app.auth().setAuth(token, USER, 'renovacion-1');
    expect(await pending).toEqual({ ok: true });
  });

  it('con el reloj del móvil adelantado no renueva en cada petición', async () => {
    const app = await openApp(jwt('viejo', -MINUTE));
    const calls = serve(({ path }) =>
      path === '/auth/refresh'
        ? json(200, { access_token: jwt('nuevo', -MINUTE), refresh_token: 'renovacion-2', user: USER })
        : json(200, { ok: true }),
    );

    await app.api.get('/api/v1/uno');
    await app.api.get('/api/v1/dos');
    expect(calls).toEqual(['/auth/refresh', '/uno', '/dos']);
  });
});

describe('segundo intento del análisis de la foto', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it.each([
    [422, 2],
    [502, 2],
    [403, 1],
    [429, 1],
  ])('con un %i hace %i intento(s)', async (status, attempts) => {
    const app = await openApp(jwt('vale', 15 * MINUTE));
    const calls = serve(() => json(status, { detail: 'no' }));

    await expect(app.analyzeMealPhoto('foto', 'image/jpeg')).rejects.toMatchObject({ status });
    expect(calls).toHaveLength(attempts);
  });
});
