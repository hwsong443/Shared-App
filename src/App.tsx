import { onAuthStateChanged, type User } from 'firebase/auth';
import { getDoc, type FirestoreError } from 'firebase/firestore';
import { useEffect, useRef, useState } from 'react';
import { CacheClearError, getAuthInstance, getConfig, initFirestoreForUser } from './firebase/app';
import { StoreProvider, UiProvider, useStore, useToday } from './data/context';
import { paths } from './data/paths';
import { HouseholdStore } from './data/store';
import { todayKey } from './domain/dates';
import { Login } from './screens/Login';
import { Splash, StatusScreen } from './screens/Status';
import { Today } from './screens/Today';
import { Recipes } from './screens/Recipes';
import { RecipeEditor } from './screens/RecipeEditor';
import { Plan } from './screens/Plan';
import { Picker } from './screens/Picker';
import { Shop } from './screens/Shop';
import { Settings } from './screens/Settings';
import { signOutSafely } from './screens/signOut';
import { SyncBadge, ToastRegion } from './ui/components';
import { SlotMenuHost } from './screens/SlotActions';
import { IconBag, IconBook, IconCalendar, IconHome } from './ui/icons';
import { navPlacement, useLayout } from './ui/layout';
import { match, navigate, useLocation } from './ui/router';
import { UpdatePrompt } from './ui/UpdatePrompt';
import { QuotaBanner } from './screens/QuotaBanner';

type Gate =
  | { kind: 'starting' }
  | { kind: 'signedOut' }
  | { kind: 'checking' }
  | { kind: 'ready'; store: HouseholdStore }
  | { kind: 'noAccess'; user: User }
  | { kind: 'needsConnection'; user: User }
  | { kind: 'cacheError'; user: User }
  | { kind: 'error'; message: string };

export function App() {
  const [gate, setGate] = useState<Gate>({ kind: 'starting' });
  const storeRef = useRef<HouseholdStore | null>(null);

  useEffect(() => {
    const auth = getAuthInstance();
    return onAuthStateChanged(auth, async (user) => {
      storeRef.current?.dispose();
      storeRef.current = null;
      if (!user) {
        setGate({ kind: 'signedOut' });
        return;
      }
      // No private UI until the account's access has been resolved.
      setGate({ kind: 'checking' });
      try {
        const db = await initFirestoreForUser(user.uid);
        const snap = await getDoc(paths.household(db));
        if (!snap.exists()) {
          setGate({ kind: 'noAccess', user });
          return;
        }
        const store = new HouseholdStore(db, user.uid);
        store.start();
        storeRef.current = store;
        // Demo/test builds only: lets the local scale test inspect listener scope. Never in release.
        if (getConfig().mode === 'demo') (window as unknown as { __mpDebug?: HouseholdStore }).__mpDebug = store;
        setGate({ kind: 'ready', store });
        void store.warm(todayKey(String(snap.get('timeZone') ?? 'Europe/London')));
      } catch (e) {
        if (e instanceof CacheClearError) setGate({ kind: 'cacheError', user });
        else if ((e as FirestoreError).code === 'permission-denied') setGate({ kind: 'noAccess', user });
        else if ((e as FirestoreError).code === 'unavailable') setGate({ kind: 'needsConnection', user });
        else setGate({ kind: 'error', message: (e as Error).message });
      }
    });
  }, []);

  switch (gate.kind) {
    case 'starting':
    case 'checking':
      return <Splash />;
    case 'signedOut':
      return <Login />;
    case 'noAccess':
      return (
        <StatusScreen title="No access" action={{ label: 'Sign out', onClick: () => void signOutSafely(null) }}>
          <p>
            You’re signed in as <strong>{gate.user.email}</strong>, but this account isn’t one of the two accounts allowed to use this household.
          </p>
          <p>If this is unexpected, ask the household owner to check the allowlist in Firebase.</p>
        </StatusScreen>
      );
    case 'needsConnection':
      return (
        <StatusScreen title="Connect to finish signing in" action={{ label: 'Try again', onClick: () => location.reload() }}>
          <p>The first sign-in on a phone needs an internet connection. After that, your recent plans and recipes are available offline.</p>
        </StatusScreen>
      );
    case 'cacheError':
      return (
        <StatusScreen title="Couldn’t clear old offline data" action={{ label: 'Try again', onClick: () => location.reload() }}>
          <p>
            Offline data from a previous account is still on this device and couldn’t be removed, so we haven’t opened your household. Close other tabs of this app and try again.
            If it persists, clear this site’s data in Safari settings.
          </p>
        </StatusScreen>
      );
    case 'error':
      return (
        <StatusScreen title="Something went wrong" action={{ label: 'Reload', onClick: () => location.reload() }}>
          <p>{gate.message}</p>
        </StatusScreen>
      );
    case 'ready':
      return (
        <StoreProvider store={gate.store}>
          <ReadyApp />
        </StoreProvider>
      );
  }
}

function ReadyApp() {
  const store = useStore();
  const tz = store.household?.timeZone ?? 'Europe/London';
  return (
    <UiProvider initialToday={todayKey(tz)}>
      <Shell />
    </UiProvider>
  );
}

const TABS = [
  { id: 'today', label: 'Today', href: '/today', Icon: IconHome },
  { id: 'recipes', label: 'Recipes', href: '/recipes', Icon: IconBook },
  { id: 'plan', label: 'Plan', href: '/plan', Icon: IconCalendar },
  { id: 'shop', label: 'Shop', href: '/shop', Icon: IconBag },
] as const;

function activeTab(path: string): string {
  const seg = path.split('/')[1] || 'today';
  return seg === 'settings' ? '' : seg;
}

function Nav({ placement }: { placement: 'bottom' | 'rail-left' | 'rail-right' }) {
  const { path } = useLocation();
  const active = activeTab(path);
  return (
    <nav className={`nav ${placement === 'bottom' ? 'bar-bottom' : placement}`} aria-label="Primary">
      {placement !== 'bottom' && (
        <div className="rail-status">
          <SyncBadge compact />
        </div>
      )}
      <ul>
        {TABS.map(({ id, label, href, Icon }) => (
          <li key={id}>
            <a
              href={href}
              className={`nav-item${active === id ? ' active' : ''}`}
              aria-current={active === id ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                navigate(href);
              }}
            >
              <Icon size={24} />
              <span>{label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Routes() {
  const { path } = useLocation();
  let m: Record<string, string> | null;
  if (path === '/' || path === '/today') return <Today />;
  if (path === '/recipes') return <Recipes selectedId={null} />;
  if (path === '/recipes/new') return <RecipeEditor recipeId={null} />;
  if ((m = match(path, '/recipes/:id/edit'))) return <RecipeEditor recipeId={m.id!} />;
  if ((m = match(path, '/recipes/:id'))) return <Recipes selectedId={m.id!} />;
  if (path === '/plan') return <Plan />;
  if ((m = match(path, '/plan/choose/:slot')) && (m.slot === 'lunch' || m.slot === 'dinner')) return <Picker slot={m.slot} />;
  if (path === '/shop') return <Shop />;
  if (path === '/settings') return <Settings section={null} />;
  if ((m = match(path, '/settings/:section'))) return <Settings section={m.section!} />;
  return (
    <div className="page">
      <h1 className="page-title" tabIndex={-1} data-autofocus>
        Not found
      </h1>
      <p>
        <a href="/today" onClick={(e) => (e.preventDefault(), navigate('/today'))}>
          Go to Today
        </a>
      </p>
    </div>
  );
}

function Shell() {
  const layout = useLayout();
  const placement = navPlacement(layout);
  const { path } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const first = useRef(true);
  useToday();

  // Move focus to the new page's heading on navigation (not on first load).
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = mainRef.current?.querySelector<HTMLElement>('[data-autofocus]');
    el?.focus({ preventScroll: true });
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [path]);

  const showFloatingStatus = placement === 'bottom' && !path.startsWith('/shop') && !path.startsWith('/settings');
  const config = getConfig();
  return (
    <div className={`app nav-${placement}`} data-layout={layout}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {config.mode === 'demo' && <div className="demo-ribbon">Demo · local emulators</div>}
      {placement !== 'bottom' && <Nav placement={placement} />}
      <main id="main" ref={mainRef} className="main" tabIndex={-1}>
        {showFloatingStatus && (
          <div className="floating-status">
            <SyncBadge compact />
          </div>
        )}
        <QuotaBanner />
        <Routes />
      </main>
      {placement === 'bottom' && <Nav placement="bottom" />}
      <SlotMenuHost />
      <ToastRegion />
      <UpdatePrompt />
    </div>
  );
}
