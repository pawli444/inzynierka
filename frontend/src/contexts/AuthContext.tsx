import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import axios from 'axios';
import { AuthSession, type AuthState } from '../api/auth-session';
import { api } from '../api/http';
import { queryClient } from '../lib/query-client';

const session = new AuthSession(
  api,
  axios.create({ baseURL: api.defaults.baseURL, withCredentials: true, timeout: 10000 }),
);
const AuthContext = createContext<(AuthState & { session: AuthSession }) | null>(null);

export function AuthProvider({
  children,
  controller = session,
}: {
  children: ReactNode;
  controller?: AuthSession;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => {
    void controller.restore();
  }, [controller]);
  useEffect(() => {
    if (state.status !== 'authenticated') {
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
