import { useEffect, useRef, useState } from 'react';
import { checkHealth } from './api.js';
import { getToken, clearToken, setUnauthorizedHandler } from './auth.js';
import AuthScreen from './screens/AuthScreen.jsx';
import ChangePasswordForm from './ChangePasswordForm.jsx';
import UploadScreen from './screens/UploadScreen.jsx';
import BrowseScreen from './screens/BrowseScreen.jsx';
import SearchScreen from './screens/SearchScreen.jsx';
import { IconBookOpen, IconFolder, IconSearch, IconUploadCloud } from './icons.jsx';
import './app.css';

/**
 * KnowledgeVault app shell.
 *
 * Layout (Nov 2026 theme): a dark navy top bar — brand left, archive
 * label, backend status and sign out right — over a horizontal pill tab
 * bar; the three screens render as white cards on a light page. On
 * narrow screens the same structure stacks, matching the phone
 * mockups.
 *
 *  - KV-19 Capture (upload wired to POST /upload)
 *  - KV-17 Browse (document list wired to GET /documents)
 *  - KV-18 Search (semantic search wired to POST /search)
 *
 * KV-31 — the screens stay mounted while hidden (no more remount on tab
 * switch), so a search query and its results survive a trip to another
 * tab. Browse still refreshes its list whenever it is navigated to from
 * the upload flow, via the browseRefresh signal.
 *
 * KV-43 — the backend requires an account token on every route except
 * /health, so the shell gates on sign-in: with no stored token the auth
 * screen replaces the workspace, and any 401 from the API (expired or
 * invalid token) clears the token and returns the user to sign-in.
 *
 * KV-59 — a password-reset link (backend KV-53) lands on the app root
 * with ?reset_token=... in the query. The shell captures the token in
 * its first state initialiser — before the KV-40 normalisation below
 * rewrites the URL to the tab hash, which also scrubs the token out of
 * the address bar — and hands it to the auth screen, whose reset mode
 * takes over the gate until the token is consumed, even for a user who
 * is still signed in on this browser.
 *
 * KV-62 — change password is a dedicated page in the shell, routed
 * as #/password alongside the KV-40 tab hashes: the top bar's Change
 * password button navigates to it, the vault tab bar stays in place,
 * and Back/Cancel return to the tab the user came from. A signed-in
 * user sets a new password with their current one, no email round
 * trip, and stays signed in on the same token. (First shipped as a
 * panel under the top bar; moved to its own page the same night
 * because the panel broke the shell layout.)
 *
 * KV-32 — the end-to-end tests found that opening Browse from the sidebar
 * showed a stale list (only the "View in Browse" button refreshed it), so
 * Browse now re-fetches every time it becomes the active tab, however the
 * user got there (sidebar, button, Back/Forward or a link).
 *
 * KV-40 — the active tab is mirrored in the URL hash (#/capture,
 * #/browse, #/search), so a refresh keeps the tab and the browser's
 * Back/Forward buttons move between tabs. Hash routing is deliberate:
 * the app will be statically hosted (S3/CloudFront), where history-API
 * rewrites are not guaranteed. The gate is unaffected: a signed-out
 * user sees the auth screen whatever the hash says, and the tab named
 * in the hash is the one shown after sign-in.
 *
 * KV-39 — the frontend carries a Vitest + React Testing Library suite
 * (auth session, API client, excerpt helper, auth screen, app shell)
 * and ESLint; CI runs lint, tests and a production build.
 *
 * KV-44 — accessibility pass: labelled controls throughout, visible
 * focus outlines on every interactive element, a real <h1>, grouped
 * tag filters, and reduced-motion support in app.css.
 */

const TABS = [
  { id: 'capture', label: 'Capture', Screen: UploadScreen, Icon: IconUploadCloud },
  { id: 'browse', label: 'Browse', Screen: BrowseScreen, Icon: IconFolder },
  { id: 'search', label: 'Search', Screen: SearchScreen, Icon: IconSearch },
];

// KV-40 — hash <-> tab mapping. The hash looks like "#/browse"; anything
// else (empty, unknown tab) is treated as "no tab named" by tabFromHash.
// KV-62 — 'password' is a routable page in the shell, not a pill tab:
// it is a valid hash view (so refresh and Back/Forward work) but never
// appears in the tab bar.
const TAB_IDS = new Set([...TABS.map((t) => t.id), 'password']);

function tabFromHash() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  return TAB_IDS.has(raw) ? raw : null;
}

function hashForTab(id) {
  return `#/${id}`;
}

function App() {
  // KV-40 — start on the tab named in the URL; Capture when it names none.
  const [tab, setTab] = useState(() => tabFromHash() ?? 'capture');
  const [backendOk, setBackendOk] = useState(null);
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()));
  // KV-59 — the reset token from an emailed link, read once from the
  // query string (see the header note); null when the visit is not a
  // reset. While set, the auth screen's reset mode owns the page.
  const [resetToken, setResetToken] = useState(
    () => new URLSearchParams(window.location.search).get('reset_token') || null,
  );
  // KV-62 — the vault tab to return to when leaving the
  // change-password page (Back/Cancel).
  const returnTab = useRef('capture');
  // Bumped every time Browse is navigated to from the upload flow, so its
  // list refreshes even though the screen no longer remounts on tab switch.
  const [browseRefresh, setBrowseRefresh] = useState(0);
  // Set by the Search screen's category cards: Browse opens with this
  // type filter already applied. The nonce makes a repeat pick of the
  // same card re-apply the filter.
  const [browseTypeSeed, setBrowseTypeSeed] = useState(null);
  // KV-49 — set when the upload flow links to one saved document:
  // Browse opens with that document selected in the detail pane. The
  // nonce makes a repeat link to the same document re-select it.
  const [browseDocSeed, setBrowseDocSeed] = useState(null);

  // api.js calls this when a protected route answers 401.
  useEffect(() => {
    setUnauthorizedHandler(() => setSignedIn(false));
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    checkHealth().then((ok) => {
      if (!cancelled) setBackendOk(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [tab, signedIn]);

  // KV-32 — Browse stays mounted while hidden, so it would keep showing the
  // list it loaded earlier. Ask it to reload whenever it becomes the active
  // tab (not on first load: it fetches for itself when it mounts).
  const previousTab = useRef(tab);
  useEffect(() => {
    if (tab === 'browse' && previousTab.current !== 'browse') {
      setBrowseRefresh((n) => n + 1);
    }
    previousTab.current = tab;
  }, [tab]);

  // KV-40 — on first load, normalise the URL to the active tab's hash.
  // replaceState, not a hash assignment, so the landing URL is rewritten
  // in place instead of gaining a duplicate history entry.
  useEffect(() => {
    if (tabFromHash() !== tab) {
      window.history.replaceState(null, '', hashForTab(tab));
    }
    // Runs once on mount; `tab` here is the initial tab by construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // KV-40 — Back/Forward (and a hand-edited hash) move the tab. Hash
  // changes caused by selectTab below also land here; the functional
  // update makes those a no-op because the tab already matches.
  useEffect(() => {
    function onHashChange() {
      const next = tabFromHash();
      if (next) setTab((cur) => (next === cur ? cur : next));
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Single path for switching tabs: state first, then the URL. Assigning
  // location.hash pushes a history entry — which is what makes Back
  // work — and fires hashchange, handled as a no-op above.
  function selectTab(next) {
    setTab(next);
    if (tabFromHash() !== next) window.location.hash = hashForTab(next);
  }

  function navigate(next, opts = {}) {
    // KV-49 — { documentId } links Browse straight to one document
    // (the "Saved" confirmation, or a duplicate's existing document).
    if (next === 'browse' && opts.documentId != null) {
      setBrowseDocSeed({ id: opts.documentId, n: Date.now() });
    }
    selectTab(next);
  }

  // KV-62 — enter/leave the change-password page, remembering the
  // tab the user came from.
  function openPasswordPage() {
    if (tab !== 'password') returnTab.current = tab;
    selectTab('password');
  }

  function closePasswordPage() {
    selectTab(returnTab.current);
  }

  function browseType(type) {
    setBrowseTypeSeed({ type, n: Date.now() });
    navigate('browse');
  }

  function signOut() {
    clearToken();
    setSignedIn(false);
  }

  return (
    <div className="kv-shell">
      {/* Signed out, the auth screen renders full-bleed with its own hero
          header (brand + backend status), so the top bar only appears
          once signed in. */}
      {signedIn && !resetToken && (
      <header className="kv-topbar">
        <h1 className="kv-brand">
          <span className="kv-brand-mark">
            <IconBookOpen size={20} />
          </span>
          KnowledgeVault
        </h1>
        <div className="kv-top-right">
          <span className="kv-archive">Personal archive</span>
          <span
            className={`kv-status-dot${backendOk == null ? '' : backendOk ? ' ok' : ' down'}`}
            title="Backend API status"
          >
            <i aria-hidden="true" />
            {backendOk == null
              ? 'checking backend…'
              : backendOk
                ? 'backend connected'
                : 'backend not running'}
          </span>
          {signedIn && (
            <>
              <button
                type="button"
                className="kv-btn kv-btn-secondary kv-btn-small"
                onClick={openPasswordPage}
              >
                Change password
              </button>
              <button
                type="button"
                className="kv-btn kv-btn-secondary kv-btn-small"
                onClick={signOut}
              >
                Sign out
              </button>
            </>
          )}
        </div>
      </header>
      )}

      {signedIn && !resetToken ? (
        <div className="kv-body">
          <nav className="kv-nav" aria-label="Primary">
            {TABS.map((t) => {
              const TabIcon = t.Icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  className="kv-tab"
                  aria-pressed={tab === t.id}
                  onClick={() => selectTab(t.id)}
                >
                  <TabIcon size={17} />
                  {t.label}
                </button>
              );
            })}
          </nav>

          <main className="kv-main">
            {TABS.map((t) => {
              const Screen = t.Screen;
              const isActive = tab === t.id;
              return (
                <div
                  key={t.id}
                  className="kv-screen"
                  hidden={!isActive}
                  aria-hidden={!isActive}
                >
                  <Screen
                    onNavigate={navigate}
                    refreshSignal={t.id === 'browse' ? browseRefresh : undefined}
                    typeSeed={t.id === 'browse' ? browseTypeSeed : undefined}
                    docSeed={t.id === 'browse' ? browseDocSeed : undefined}
                    onBrowseType={t.id === 'search' ? browseType : undefined}
                  />
                </div>
              );
            })}

            {tab === 'password' && (
              <div className="kv-changepw-page">
                <button
                  type="button"
                  className="kv-btn kv-btn-secondary kv-btn-small kv-changepw-back"
                  onClick={closePasswordPage}
                >
                  ← Back to vault
                </button>
                <ChangePasswordForm onClose={closePasswordPage} />
              </div>
            )}
          </main>
        </div>
      ) : (
        <AuthScreen
          onAuthenticated={() => setSignedIn(true)}
          resetToken={resetToken}
          onResetTokenConsumed={() => setResetToken(null)}
        />
      )}
    </div>
  );
}

export default App;
