import { browserSessionPersistence, indexedDBLocalPersistence, sendPasswordResetEmail, setPersistence, signInWithEmailAndPassword, type AuthError } from 'firebase/auth';
import { useState, type FormEvent } from 'react';
import { getAuthInstance, getConfig, isTrustedDevice, setTrustedDevice } from '../firebase/app';
import { LunchArt } from '../ui/Art';

function friendly(e: AuthError): string {
  switch (e.code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
    case 'auth/invalid-email':
      return 'That email and password don’t match an account for this household.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes, or reset your password.';
    case 'auth/network-request-failed':
      return 'No connection. Signing in needs the internet the first time.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    default:
      return 'Couldn’t sign in. Please try again.';
  }
}

export function Login() {
  const config = getConfig();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [trusted, setTrusted] = useState(isTrustedDevice());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'signin' | 'reset'>('signin');
  const [resetSent, setResetSent] = useState(false);
  let warning = false;
  try {
    warning = sessionStorage.getItem('mp:signoutWarning') === '1';
  } catch {
    /* ignore */
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'reset') {
        await sendPasswordResetEmail(getAuthInstance(), email.trim());
        setResetSent(true);
      } else {
        // Trusted phones keep the session and an offline cache; others keep neither.
        setTrustedDevice(trusted);
        await setPersistence(getAuthInstance(), trusted ? indexedDBLocalPersistence : browserSessionPersistence);
        await signInWithEmailAndPassword(getAuthInstance(), email.trim(), password);
      }
    } catch (err) {
      setError(mode === 'reset' ? 'Couldn’t send the reset email. Check the address and your connection.' : friendly(err as AuthError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="login-card">
        <div className="login-art" aria-hidden="true">
          <LunchArt />
        </div>
        <h1 className="page-title">{config.appName}</h1>
        <p className="login-sub">{mode === 'reset' ? 'We’ll email you a link to choose a new password.' : 'Sign in to your shared household.'}</p>
        {warning && (
          <p className="notice notice-warn" role="alert">
            Signed out, but some offline data couldn’t be removed from this device. It will be cleared before anyone signs in again.
          </p>
        )}
        {config.mode === 'demo' && (
          <p className="notice">
            Demo: sign in as <strong>alex@example.com</strong> or <strong>sam@example.com</strong> with password <strong>demo-pass-2026</strong>.
          </p>
        )}
        <form onSubmit={submit} noValidate>
          <label className="field">
            <span>Email</span>
            <input type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          {mode === 'signin' && (
            <label className="field">
              <span>Password</span>
              <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </label>
          )}
          {mode === 'signin' && (
            <label className="check-field">
              <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
              <span>
                Keep me signed in and save data offline on this trusted phone
              </span>
            </label>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          {resetSent && (
            <p className="notice" role="status">
              If that address belongs to this household, a reset link is on its way.
            </p>
          )}
          <button type="submit" className="pill-btn primary wide" disabled={busy || !email.trim() || (mode === 'signin' && !password)}>
            {busy ? 'Please wait…' : mode === 'reset' ? 'Send reset link' : 'Sign in'}
          </button>
        </form>
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            setMode(mode === 'signin' ? 'reset' : 'signin');
            setError(null);
            setResetSent(false);
          }}
        >
          {mode === 'signin' ? 'Forgot password?' : 'Back to sign in'}
        </button>
      </div>
    </div>
  );
}
