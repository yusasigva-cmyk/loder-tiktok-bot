import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase.ts';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  busy: boolean;
  error: string | null;
  clearError: () => void;
  signInWithGoogle: () => Promise<boolean>;
  signOutAccount: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function sanitizeDisplayName(raw: string | null | undefined): string {
  return (raw || '').trim().slice(0, 120);
}

function sanitizePhotoUrl(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim().slice(0, 500);
  return /^https:\/\//i.test(trimmed) ? trimmed : '';
}

function sanitizeProviderId(user: User): string {
  const first = user.providerData[0]?.providerId || 'google.com';
  return first.trim().slice(0, 64) || 'google.com';
}

function sanitizeEmail(raw: string | null | undefined): string {
  return (raw || '').trim().slice(0, 320);
}

function mapFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: unknown }).code)
      : '';
  switch (code) {
    case 'auth/popup-blocked':
      return 'Açılır pencere engellendi. Bu site için açılır pencerelere izin verip tekrar dene.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Giriş penceresi tamamlanmadan kapatıldı.';
    case 'auth/network-request-failed':
      return 'Ağ bağlantısı kurulamadı. İnternet bağlantını kontrol edip yeniden dene.';
    case 'auth/unauthorized-domain':
      return 'Bu alan adı Firebase yetkilendirilmiş alan adları listesinde değil.';
    case 'auth/operation-not-allowed':
      return 'Bu giriş yöntemi Firebase konsolunda henüz etkinleştirilmedi.';
    default:
      return 'Google ile giriş tamamlanamadı. Lütfen tekrar dene.';
  }
}

async function syncUserProfileToFirestore(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const uid = user.uid;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return;

  const userRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'info');

  let exists = false;
  try {
    const snap = await getDoc(userRef);
    exists = snap.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  const profileFields = {
    displayName: sanitizeDisplayName(user.displayName),
    photoUrl: sanitizePhotoUrl(user.photoURL),
    providerId: sanitizeProviderId(user),
    updatedAt: serverTimestamp(),
    lastLoginAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    if (exists) {
      batch.update(userRef, profileFields);
      batch.set(
        privateRef,
        {
          uid,
          email: sanitizeEmail(user.email),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } else {
      batch.set(userRef, {
        uid,
        ...profileFields,
        createdAt: serverTimestamp(),
      });
      batch.set(privateRef, {
        uid,
        email: sanitizeEmail(user.email),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastSyncedUidRef = useRef<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);

      if (nextUser && lastSyncedUidRef.current !== nextUser.uid) {
        lastSyncedUidRef.current = nextUser.uid;
        void syncUserProfileToFirestore(nextUser).catch(() => {
          // Structured context is already logged by handleFirestoreError.
          // Keep the LIVE chat & spam monitor usable even if profile sync fails.
        });
      } else if (!nextUser) {
        lastSyncedUidRef.current = null;
      }
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    setError(null);
    setBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      lastSyncedUidRef.current = cred.user.uid;
      void syncUserProfileToFirestore(cred.user).catch(() => {
        // Logged in handleFirestoreError; do not block sign-in state.
      });
      return true;
    } catch (err) {
      setError(mapFirebaseAuthError(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const signOutAccount = useCallback(async (): Promise<boolean> => {
    setError(null);
    setBusy(true);
    try {
      await signOut(auth);
      lastSyncedUidRef.current = null;
      return true;
    } catch {
      setError('Çıkış yapılırken bir sorun oluştu. Lütfen tekrar dene.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        busy,
        error,
        clearError,
        signInWithGoogle,
        signOutAccount,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
