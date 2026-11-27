import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AuthSession, type AuthState } from '../api/auth-session';
import { api, authApi } from '../api/http';
import { queryClient } from '../lib/query-client';

const session = new AuthSession(api, authApi);
const AuthContext = createContext<(AuthState & { session: AuthSession }) | null>(null);

export function AuthProvider({
  children,
  controller = session,
}: {
  children: ReactNode;
  controller?: AuthSession;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const hadSession = useRef(false);
  useEffect(() => {
    void controller.restore();
  }, [controller]);
  useEffect(() => {
    if (state.status === 'authenticated') {
      hadSession.current = true;
    } else if (hadSession.current) {
      hadSession.current = false;
      void queryClient.cancelQueries();
      queryClient.clear();
    }
  }, [state.status]);
  return (
    <AuthContext.Provider value={{ ...state, session: controller }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth requires AuthProvider');
  return context;
}
