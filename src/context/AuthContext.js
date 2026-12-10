"use client";
import { createContext, useCallback, useContext, useEffect, useState } from 'react';

// AuthContext holds loading state, auth status, user profile, and
// server-derived effective capabilities + authorizationVersion.
const AuthContext = createContext({
  loading: true,
  isAuthenticated: false,
  user: null,
  capabilities: [],
  authorizationVersion: null,
  refetch: async () => {},
});

function normalizeUserPayload(data) {
  const isAuthenticated = Boolean(data?.email);
  if (!isAuthenticated) {
    return {
      loading: false,
      isAuthenticated: false,
      user: null,
      capabilities: [],
      authorizationVersion: null,
    };
  }
  const capabilities = Array.isArray(data.capabilities) ? data.capabilities : [];
  const authorizationVersion =
    typeof data.authorizationVersion === 'string' ? data.authorizationVersion : null;
  return {
    loading: false,
    isAuthenticated: true,
    user: { ...data, capabilities, authorizationVersion },
    capabilities,
    authorizationVersion,
  };
}

export const AuthProvider = ({ children }) => {
  const [state, setState] = useState({
    loading: true,
    isAuthenticated: false,
    user: null,
    capabilities: [],
    authorizationVersion: null,
  });

  const fetchProfile = useCallback(async () => {
    try {
      const res = await fetch('/api/user/profile', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setState(normalizeUserPayload(data));
      } else {
        setState({
          loading: false,
          isAuthenticated: false,
          user: null,
          capabilities: [],
          authorizationVersion: null,
        });
      }
    } catch {
      setState({
        loading: false,
        isAuthenticated: false,
        user: null,
        capabilities: [],
        authorizationVersion: null,
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    // All setState calls happen asynchronously (after await), never during the effect body
    (async () => {
      try {
        const res = await fetch('/api/user/profile', { cache: 'no-store' });
        if (cancelled) return;
        if (res.ok) {
          const data = await res.json();
          if (cancelled) return;
          setState(normalizeUserPayload(data));
        } else {
          setState({
            loading: false,
            isAuthenticated: false,
            user: null,
            capabilities: [],
            authorizationVersion: null,
          });
        }
      } catch {
        if (!cancelled) {
          setState({
            loading: false,
            isAuthenticated: false,
            user: null,
            capabilities: [],
            authorizationVersion: null,
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, refetch: fetchProfile }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
