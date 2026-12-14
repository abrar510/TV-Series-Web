import React, { createContext, useContext, useState, useEffect } from 'react';
import { AdminUser } from '../types';
import { adminApi, setCsrfToken } from '../services/api';

interface SetupInput {
  setupSecret: string;
  email: string;
  password: string;
  displayName: string;
}

interface AuthContextType {
  user: AdminUser | null;
  loading: boolean;
  needsSetup: boolean;
  setupSecretConfigured: boolean;
  login: (email: string, password: string) => Promise<void>;
  setupAdmin: (input: SetupInput) => Promise<void>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [setupSecretConfigured, setSetupSecretConfigured] = useState(false);

  const checkAuth = async () => {
    setLoading(true);
    try {
      try {
        const meRes = await adminApi.getMe();
        if (meRes && meRes.user) {
          setCsrfToken(meRes.csrfToken || null);
          setUser(meRes.user);
          setNeedsSetup(false);
          return;
        }
      } catch {
        setUser(null);
        setCsrfToken(null);
      }

      try {
        const status = await adminApi.getSetupStatus();
        setNeedsSetup(Boolean(status.needsSetup));
        setSetupSecretConfigured(Boolean(status.setupSecretConfigured));
      } catch {
        setNeedsSetup(false);
        setSetupSecretConfigured(false);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    checkAuth();
  }, []);

  const login = async (email: string, password: string) => {
    const res = await adminApi.login({ email, password });
    setCsrfToken(res.csrfToken || null);
    setUser(res.user);
    setNeedsSetup(false);
  };

  const setupAdmin = async ({ setupSecret, email, password, displayName }: SetupInput) => {
    const res = await adminApi.setupInitialAdmin({
      setupSecret,
      email,
      password,
      display_name: displayName,
    });
    setCsrfToken(res.csrfToken || null);
    setUser(res.user);
    setNeedsSetup(false);
  };

  const logout = async () => {
    try {
      await adminApi.logout();
    } catch {}
    setCsrfToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, needsSetup, setupSecretConfigured, login, setupAdmin, logout, checkAuth }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
