import {
  changePassword,
  checkHealth,
  forgotPassword,
  login,
  resetPassword,
  signup,
  listDocuments,
  searchDocuments,
  uploadDocument,
} from './api.js';
import { getToken, setToken, setUnauthorizedHandler } from './auth.js';

// KV-39 — the API client owns three behaviours the screens rely on:
// the Bearer header on protected routes, the 401 session reset, and
// error objects carrying status/detail/code for readable messages.
function mockFetch(status, body) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

describe('api client', () => {
  beforeEach(() => {
    localStorage.clear();
    setUnauthorizedHandler(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('checkHealth is true only when the backend reports ok', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { status: 'ok' }));
    await expect(checkHealth()).resolves.toBe(true);

    vi.stubGlobal('fetch', mockFetch(200, { status: 'starting' }));
    await expect(checkHealth()).resolves.toBe(false);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    await expect(checkHealth()).resolves.toBe(false);
  });

  it('sends the stored token as a Bearer header on protected routes', async () => {
    setToken('tok-abc');
    const fetchMock = mockFetch(200, []);
    vi.stubGlobal('fetch', fetchMock);

    await listDocuments();

    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers.Authorization).toBe('Bearer tok-abc');
  });

  it('sends no Authorization header when signed out', async () => {
    const fetchMock = mockFetch(200, []);
    vi.stubGlobal('fetch', fetchMock);

    await listDocuments();

    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers.Authorization).toBeUndefined();
  });

  it('posts the query as JSON for search', async () => {
    const fetchMock = mockFetch(200, []);
    vi.stubGlobal('fetch', fetchMock);

    await searchDocuments('transformers', 5);

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/search');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ query: 'transformers', limit: 5 });
  });

  it('a 401 from a protected route clears the token and notifies the shell', async () => {
    setToken('expired');
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', mockFetch(401, { detail: 'token expired', code: 'token_expired' }));

    await expect(listDocuments()).rejects.toMatchObject({
      status: 401,
      detail: 'token expired',
      code: 'token_expired',
    });
    expect(getToken()).toBeNull();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a 401 from login itself keeps the session and surfaces the error', async () => {
    // A failed login is a 401 too (invalid_credentials) — it must read
    // as a form error, not trigger the session reset.
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', mockFetch(401, { detail: 'Invalid credentials', code: 'invalid_credentials' }));

    await expect(login('a@b.c', 'wrong-password')).rejects.toMatchObject({
      status: 401,
      code: 'invalid_credentials',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('signup returns the issued token payload', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { access_token: 'new-tok' }));
    await expect(signup('a@b.c', 'long-enough')).resolves.toEqual({ access_token: 'new-tok' });
  });

  it('forgotPassword posts the email and resolves the 202 message (KV-59)', async () => {
    const fetchMock = mockFetch(202, {
      message: 'If an account exists for that email, we have sent a link.',
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(forgotPassword('a@b.c')).resolves.toEqual({
      message: 'If an account exists for that email, we have sent a link.',
    });

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/auth/forgot-password');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ email: 'a@b.c' });
  });

  it('resetPassword posts the token and new password, and returns the session (KV-59)', async () => {
    const fetchMock = mockFetch(200, { access_token: 'tok-new' });
    vi.stubGlobal('fetch', fetchMock);

    await expect(resetPassword('tok-123', 'long-enough')).resolves.toEqual({
      access_token: 'tok-new',
    });

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/auth/reset-password');
    expect(JSON.parse(options.body)).toEqual({ token: 'tok-123', password: 'long-enough' });
  });

  it('a dead reset link carries its code without touching the session (KV-59)', async () => {
    setToken('tok-abc');
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal(
      'fetch',
      mockFetch(400, {
        detail: 'This reset link has expired. Ask for a new one.',
        code: 'reset_token_expired',
      }),
    );

    await expect(resetPassword('tok-old', 'long-enough')).rejects.toMatchObject({
      status: 400,
      code: 'reset_token_expired',
    });
    expect(getToken()).toBe('tok-abc');
    expect(handler).not.toHaveBeenCalled();
  });

  it('non-401 errors carry status and detail without clearing the token', async () => {
    setToken('tok-abc');
    vi.stubGlobal('fetch', mockFetch(500, { detail: 'boom' }));

    await expect(listDocuments()).rejects.toMatchObject({ status: 500, detail: 'boom' });
    expect(getToken()).toBe('tok-abc');
  });

  it('changePassword posts both passwords with the session token (KV-62)', async () => {
    setToken('tok-abc');
    const fetchMock = mockFetch(200, { message: 'Password changed.' });
    vi.stubGlobal('fetch', fetchMock);

    await expect(changePassword('old-password', 'new-password')).resolves.toEqual({
      message: 'Password changed.',
    });

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/auth/change-password');
    expect(options.headers.Authorization).toBe('Bearer tok-abc');
    expect(JSON.parse(options.body)).toEqual({
      current_password: 'old-password',
      new_password: 'new-password',
    });
  });

  it('a wrong current password is a 400 form error, not a sign-out (KV-62)', async () => {
    setToken('tok-abc');
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal(
      'fetch',
      mockFetch(400, {
        detail: 'Your current password is not right.',
        code: 'wrong_password',
      }),
    );

    await expect(changePassword('not-it', 'new-password')).rejects.toMatchObject({
      status: 400,
      code: 'wrong_password',
      detail: 'Your current password is not right.',
    });
    expect(getToken()).toBe('tok-abc');
    expect(handler).not.toHaveBeenCalled();
  });

  // KV-49 — a controllable XMLHttpRequest for the upload path: captures
  // the request, fires the progress events the test lists, then answers
  // with the given status/body on the next tick.
  function mockXhr({ status = 200, body = {}, progress = [] } = {}) {
    let instance = null;
    class FakeXhr {
      constructor() {
        instance = this;
        this.upload = {};
        this.headers = {};
        this.status = 0;
        this.response = null;
      }
      open(method, url) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(name, value) {
        this.headers[name] = value;
      }
      send(sent) {
        this.sentBody = sent;
        queueMicrotask(() => {
          for (const e of progress) this.upload.onprogress?.(e);
          this.status = status;
          this.response = body;
          this.onload?.();
        });
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    return () => instance;
  }

  it('upload with onProgress reports percent and resolves the saved record (KV-49)', async () => {
    const getXhr = mockXhr({
      status: 200,
      body: { id: 7, filename: 'a.pdf' },
      progress: [
        { lengthComputable: true, loaded: 25, total: 100 },
        { lengthComputable: true, loaded: 100, total: 100 },
      ],
    });
    const seen = [];
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });

    await expect(
      uploadDocument(file, { onProgress: (pct) => seen.push(pct) }),
    ).resolves.toEqual({ id: 7, filename: 'a.pdf' });

    expect(seen).toEqual([25, 100]);
    expect(getXhr().method).toBe('POST');
    expect(getXhr().url).toContain('/upload');
    expect(getXhr().sentBody).toBeInstanceOf(FormData);
  });

  it('upload with onProgress sends the Bearer <redacted> (KV-49)', async () => {
    setToken('tok-abc');
    const getXhr = mockXhr({ status: 200, body: { id: 1, filename: 'a.pdf' } });

    await uploadDocument(new File(['x'], 'a.pdf'), { onProgress: () => {} });

    expect(getXhr().headers.Authorization).toBe('Bearer ' + 'tok-abc');
  });

  it('upload errors through XHR carry status, detail, code and existing (KV-58)', async () => {
    mockXhr({
      status: 409,
      body: {
        detail: 'This looks like a file you already uploaded: "notes.txt".',
        code: 'duplicate_document',
        existing: { id: 3, filename: 'notes.txt' },
      },
    });

    await expect(
      uploadDocument(new File(['x'], 'notes.txt'), { onProgress: () => {} }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'duplicate_document',
      detail: 'This looks like a file you already uploaded: "notes.txt".',
      existing: { id: 3, filename: 'notes.txt' },
    });
  });

  it('upload without onProgress still uses fetch (KV-49)', async () => {
    const fetchMock = mockFetch(200, { id: 9, filename: 'a.pdf' });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      uploadDocument(new File(['x'], 'a.pdf', { type: 'application/pdf' })),
    ).resolves.toEqual({ id: 9, filename: 'a.pdf' });

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/upload');
    expect(options.method).toBe('POST');
    expect(options.body).toBeInstanceOf(FormData);
  });
});
