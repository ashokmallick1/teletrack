import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { UserProfile, OrganizationMembership, Organization } from '@teletrack/shared-types';
import { TeleTrackApiClient } from '@teletrack/api-client';

interface AuthContextType {
  user: UserProfile | null;
  memberships: OrganizationMembership[];
  organizations: Organization[];
  activeOrg: Organization | null;
  activeMembership: OrganizationMembership | null;
  token: string | null;
  client: TeleTrackApiClient;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, fullName: string, orgName?: string) => Promise<void>;
  logout: () => void;
  switchOrganization: (orgId: string) => Promise<void>;
  createNewOrganization: (name: string, slug?: string) => Promise<Organization>;
  refreshAuthData: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function safeReadSavedUser(): UserProfile | null {
  try {
    const saved = localStorage.getItem('teletrack_user');
    return saved ? (JSON.parse(saved) as UserProfile) : null;
  } catch {
    localStorage.removeItem('teletrack_user');
    return null;
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('teletrack_token'));
  const [user, setUser] = useState<UserProfile | null>(safeReadSavedUser);
  const [memberships, setMemberships] = useState<OrganizationMembership[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [activeOrg, setActiveOrg] = useState<Organization | null>(null);
  const [activeMembership, setActiveMembership] = useState<OrganizationMembership | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const tokenRef = useRef<string | null>(token);
  const activeOrgIdRef = useRef<string | null>(activeOrg?.id ?? localStorage.getItem('teletrack_active_org'));
  tokenRef.current = token;
  activeOrgIdRef.current = activeOrg?.id ?? localStorage.getItem('teletrack_active_org');

  const client = useMemo(
    () =>
      new TeleTrackApiClient({
        baseUrl: '',
        getToken: () => tokenRef.current || localStorage.getItem('teletrack_token'),
        getOrganizationId: () => activeOrgIdRef.current || localStorage.getItem('teletrack_active_org') || null
      }),
    []
  );

  const logout = useCallback(() => {
    localStorage.removeItem('teletrack_token');
    localStorage.removeItem('teletrack_user');
    localStorage.removeItem('teletrack_active_org');
    tokenRef.current = null;
    activeOrgIdRef.current = null;
    setToken(null);
    setUser(null);
    setMemberships([]);
    setOrganizations([]);
    setActiveOrg(null);
    setActiveMembership(null);
  }, []);

  const applyActiveOrg = useCallback(
    (selected: Organization, currentUser: UserProfile | null, currentMemberships: OrganizationMembership[]) => {
      setActiveOrg(selected);
      activeOrgIdRef.current = selected.id;
      localStorage.setItem('teletrack_active_org', selected.id);
      const mem = currentMemberships.find(m => m.organizationId === selected.id) || null;
      if (mem) {
        setActiveMembership(mem);
      } else if (currentUser?.isSuperAdmin) {
        setActiveMembership({
          id: 'super-admin-membership',
          organizationId: selected.id,
          userId: currentUser.id,
          role: 'SUPER_ADMIN',
          isActive: true,
          createdAt: '',
          updatedAt: ''
        });
      } else {
        setActiveMembership(null);
      }
    },
    []
  );

  const loadUserData = useCallback(async () => {
    const currentToken = tokenRef.current || localStorage.getItem('teletrack_token');
    if (!currentToken) {
      setIsLoading(false);
      return;
    }
    try {
      const data = await client.getMe();
      setUser(data.user);
      localStorage.setItem('teletrack_user', JSON.stringify(data.user));
      const nextMemberships = data.memberships || [];
      setMemberships(nextMemberships);

      const orgs = (await client.getOrganizations()) || [];
      setOrganizations(orgs);
      if (orgs.length > 0) {
        const savedOrgId = localStorage.getItem('teletrack_active_org');
        const selected = orgs.find(o => o.id === savedOrgId) || orgs[0];
        applyActiveOrg(selected, data.user, nextMemberships);
      }
    } catch (err: any) {
      if (err?.status === 401) {
        logout();
      } else {
        console.error('Failed to load auth session:', err);
      }
    } finally {
      setIsLoading(false);
    }
  }, [client, applyActiveOrg, logout]);

  useEffect(() => {
    void loadUserData();
  }, [token, loadUserData]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `Login failed (${res.status})`);
      }
      const data = await res.json();
      localStorage.setItem('teletrack_token', data.token);
      localStorage.setItem('teletrack_user', JSON.stringify(data.user));
      tokenRef.current = data.token;
      setToken(data.token);
      setUser(data.user);
      const nextMemberships: OrganizationMembership[] = data.memberships || [];
      setMemberships(nextMemberships);

      const orgs = (await client.getOrganizations()) || [];
      setOrganizations(orgs);
      if (orgs.length > 0) {
        applyActiveOrg(orgs[0], data.user, nextMemberships);
      } else if (nextMemberships.length > 0 && nextMemberships[0].organization) {
        applyActiveOrg(nextMemberships[0].organization, data.user, nextMemberships);
      }
    },
    [client, applyActiveOrg]
  );

  const register = useCallback(
    async (email: string, password: string, fullName: string, orgName?: string) => {
      const res = await fetch('/api/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, fullName, organizationName: orgName })
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `Registration failed (${res.status})`);
      }
      const data = await res.json();
      localStorage.setItem('teletrack_token', data.token);
      localStorage.setItem('teletrack_user', JSON.stringify(data.user));
      tokenRef.current = data.token;
      setToken(data.token);
      setUser(data.user);
      const nextMemberships: OrganizationMembership[] =
        data.memberships || (data.membership ? [data.membership] : []);
      setMemberships(nextMemberships);
      if (data.organization) {
        setOrganizations([data.organization]);
        applyActiveOrg(data.organization, data.user, nextMemberships);
      }
    },
    [applyActiveOrg]
  );

  const switchOrganization = useCallback(
    async (orgId: string) => {
      const target = organizations.find(o => o.id === orgId);
      if (target) {
        applyActiveOrg(target, user, memberships);
      }
    },
    [organizations, user, memberships, applyActiveOrg]
  );

  const createNewOrganization = useCallback(
    async (name: string, slug?: string) => {
      const org = await client.createOrganization({ name, slug });
      await loadUserData();
      setActiveOrg(org);
      activeOrgIdRef.current = org.id;
      localStorage.setItem('teletrack_active_org', org.id);
      return org;
    },
    [client, loadUserData]
  );

  const contextValue = useMemo(
    () => ({
      user,
      memberships,
      organizations,
      activeOrg,
      activeMembership,
      token,
      client,
      isLoading,
      login,
      register,
      logout,
      switchOrganization,
      createNewOrganization,
      refreshAuthData: loadUserData
    }),
    [
      user,
      memberships,
      organizations,
      activeOrg,
      activeMembership,
      token,
      client,
      isLoading,
      login,
      register,
      logout,
      switchOrganization,
      createNewOrganization,
      loadUserData
    ]
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
