/**
 * KnowledgeVault API client.
 *
 * Talks to the FastAPI backend (KV-13/14/15/16/21). The base URL defaults to
 * the local dev server and can be overridden with VITE_API_URL for deployed
 * environments.
 *
 * KV-43: every route except /health requires the account token issued by
 * POST /auth/signup or POST /auth/login. The token rides on each request
 * as `Authorization: Bearer <token>`; a 401 from a protected route clears
 * the token and notifies the app shell, which returns the user to the
 * sign-in screen.
 */

import { getToken, clearToken, notifyUnauthorized } from './auth.js';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000';

function authHeaders(extra = {}) {
  const token = getToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

async function handleResponse(res, action, { isAuthCall = false } = {}) {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw errorFromBody(res.status, body, action, { isAuthCall });
  }
  return res.json();
}

/**
 * Build the Error a screen receives from a failed API call, carrying the
 * HTTP status, the raw detail (a string, or an object such as the KV-25
 * duplicate payload with id/filename) and the backend's machine-readable
 * error code (KV-52: file_too_large, empty_query, ...). Shared by the
 * fetch path above and the XHR upload path below so both report errors
 * in exactly the same shape.
 */
function errorFromBody(status, body, action, { isAuthCall = false } = {}) {
  const detail = body?.detail;
  // A 401 from a protected route means the token is missing, expired
  // (24h lifetime) or invalid: drop it and send the user to sign in.
  // Auth calls themselves are exempt - a failed login is a 401 too
  // (invalid_credentials) and must surface as a form error instead.
  if (status === 401 && !isAuthCall) {
    clearToken();
    notifyUnauthorized();
  }
  const err = new Error(
    typeof detail === 'string'
      ? detail
      : `${action} failed (HTTP ${status})`,
  );
  // KV-29: carry the HTTP status and the raw detail so screens can show
  // a specific, readable message per failure case. KV-43: also carry the
  // backend's machine-readable error code. KV-25: a duplicate upload
  // also carries `existing` ({id, filename, uploaded_at}), so the
  // screen can link to the document already stored.
  err.status = status;
  err.detail = detail;
  err.code = body?.code;
  err.existing = body?.existing ?? null;
  return err;
}

/**
 * Create an account (KV-43). Returns { access_token, ... } on success;
 * the caller stores the token. Password must be 8+ characters.
 */
export async function signup(email, password) {
  const res = await fetch(`${API_BASE}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return handleResponse(res, 'Sign up', { isAuthCall: true });
}

/**
 * Sign in to an existing account (KV-43). Returns { access_token, ... }
 * on success; the caller stores the token.
 */
export async function login(email, password) {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return handleResponse(res, 'Sign in', { isAuthCall: true });
}

/**
 * Ask for a password-reset email (KV-59; backend KV-53). The backend
 * answers 202 with the same message whether or not the address has an
 * account, so callers show that message verbatim and learn nothing
 * about which addresses are registered. Returns { message }.
 */
export async function forgotPassword(email) {
  const res = await fetch(`${API_BASE}/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return handleResponse(res, 'Request a reset link', { isAuthCall: true });
}

/**
 * Set a new password with the token from the reset email (KV-59;
 * backend KV-53). On success the backend answers as login does —
 * { access_token, ... } — and the caller stores the token, so the
 * user lands signed in. A weak password is a 422 and does not spend
 * the link; a spent, replaced or expired link is a 400 with code
 * invalid_reset_token, reset_token_used or reset_token_expired.
 */
export async function resetPassword(token, password) {
  const res = await fetch(`${API_BASE}/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, password }),
  });
  return handleResponse(res, 'Reset password', { isAuthCall: true });
}

/**
 * Change the signed-in user's password (KV-62; backend KV-62). Needs
 * the session token and the current password; on success the backend
 * answers 200 { message } and the same token keeps working, so the
 * user stays signed in. A wrong current password is a 400
 * (wrong_password) — deliberately not a 401, so it surfaces as a form
 * error instead of triggering the session reset above. A weak,
 * over-long or unchanged new password is a 422 (weak_password,
 * password_too_long, same_password); repeated wrong current passwords
 * are a 429 (too_many_attempts). Every error carries the backend's
 * detail text, which the form shows verbatim.
 */
export async function changePassword(currentPassword, newPassword) {
  const res = await fetch(`${API_BASE}/auth/change-password`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  });
  return handleResponse(res, 'Change password');
}

/**
 * Upload a document (KV-19). Accepts a File/Blob; the backend supports
 * application/pdf and text/plain. Notes and article text are uploaded as
 * text/plain files. Returns the saved document record including tags and
 * summary once enrichment completes.
 *
 * KV-49 — fetch reports no upload progress, so when the caller passes
 * onProgress the upload goes through XMLHttpRequest instead, whose
 * upload.onprogress fires with bytes sent; the callback receives a
 * 0-100 percent. Without onProgress the fetch path is used, so the
 * existing behaviour (and tests) are unchanged. Both paths report
 * errors in the same shape: an Error carrying status, detail and code.
 */
export async function uploadDocument(file, { onProgress } = {}) {
  const form = new FormData();
  form.append('file', file);
  if (typeof onProgress !== 'function') {
    const res = await fetch(`${API_BASE}/upload`, {
      method: 'POST',
      headers: authHeaders(),
      body: form,
    });
    return handleResponse(res, 'Upload');
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/upload`);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      // lengthComputable is false when the size is unknown (chunked
      // encoding); then there is no honest percent to report.
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
      }
    };
    xhr.onload = () => {
      const body =
        xhr.response && typeof xhr.response === 'object'
          ? xhr.response
          : null;
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body);
        return;
      }
      reject(errorFromBody(xhr.status, body || {}, 'Upload'));
    };
    // A network failure leaves status 0 and no body: the Error has no
    // status, which screens already read as "backend unreachable".
    xhr.onerror = () => reject(new Error('Upload failed (network error)'));
    xhr.send(form);
  });
}

/**
 * List uploaded documents, most recent first (KV-17).
 */
export async function listDocuments() {
  const res = await fetch(`${API_BASE}/documents`, {
    headers: authHeaders(),
  });
  return handleResponse(res, 'Could not load documents');
}

/**
 * Fetch one document's full record (KV-30). The list endpoint returns
 * summary fields only, so the Browse detail pane loads the full record
 * on selection to show the real source excerpt.
 */
export async function getDocument(id) {
  const res = await fetch(`${API_BASE}/documents/${id}`, {
    headers: authHeaders(),
  });
  return handleResponse(res, 'Could not load document');
}

/**
 * Semantic search over the vault (KV-18). Returns ranked results, one per
 * document, each with its best-matching snippet, similarity score, tags and
 * summary.
 */
export async function searchDocuments(query, limit = 10) {
  const res = await fetch(`${API_BASE}/search`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, limit }),
  });
  return handleResponse(res, 'Search');
}

/**
 * Delete a document and everything derived from it (KV-22). The backend
 * removes the document record plus its chunks and embeddings (cascade),
 * so it disappears from /documents and /search alike.
 */
export async function deleteDocument(id) {
  const res = await fetch(`${API_BASE}/documents/${id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  return handleResponse(res, 'Delete');
}

/**
 * Backend liveness check for the header status indicator. /health is the
 * one route that stays open without a token.
 */
export async function checkHealth() {
  try {
    const res = await fetch(`${API_BASE}/health`);
    const data = await res.json();
    return data.status === 'ok';
  } catch {
    return false;
  }
}
