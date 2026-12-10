import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const roleState = vi.hoisted(() => ({ docs: [] }));
const findImpl = vi.hoisted(() => vi.fn(() => ({ lean: async () => roleState.docs })));
const dbConnectMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/lib/mongodb', () => ({ default: dbConnectMock }));
vi.mock('@/models/Role', () => ({
  default: { find: (...args) => findImpl(...args) },
}));
vi.mock('@/components/common/PremiumFeatureLock', () => ({
  default: ({ featureName, variant }) => (
    <div data-testid="premium-lock" data-variant={variant}>
      Locked: {featureName}
    </div>
  ),
}));

import PermissionGate from '@/components/common/PermissionGate';
import { getEffectivePermissionsDB, invalidateRoleCache } from '@/lib/accessControl';
import { PERMISSIONS, ROLES } from '@/lib/constants';

beforeEach(() => {
  vi.clearAllMocks();
  invalidateRoleCache();
  roleState.docs = [
    { value: ROLES.ADMIN, isAdmin: true, permissions: ['ALL'] },
    { value: ROLES.USER, isAdmin: false, permissions: [PERMISSIONS.VIEW_OWN_PROFILE] },
  ];
  findImpl.mockImplementation(() => ({ lean: async () => roleState.docs }));
  dbConnectMock.mockResolvedValue(undefined);
});

describe('PermissionGate', () => {
  it('never renders privileged children or lock UI while loading', () => {
    const permittedUser = {
      role: ROLES.ADMIN,
      capabilities: Object.values(PERMISSIONS),
    };

    const htmlDefault = renderToStaticMarkup(
      <PermissionGate user={permittedUser} permission={PERMISSIONS.VIEW_USERS} loading>
        <span>Secret Panel</span>
      </PermissionGate>
    );
    expect(htmlDefault).toBe('');

    const htmlWithFallback = renderToStaticMarkup(
      <PermissionGate
        user={permittedUser}
        permission={PERMISSIONS.VIEW_USERS}
        loading
        loadingFallback={<span>Checking access…</span>}
      >
        <span>Secret Panel</span>
      </PermissionGate>
    );
    expect(htmlWithFallback).toContain('Checking access…');
    expect(htmlWithFallback).not.toContain('Secret Panel');
    expect(htmlWithFallback).not.toContain('Locked:');
  });

  it('fails closed when user or server-derived capabilities are missing (no role-map fallback)', () => {
    const htmlNull = renderToStaticMarkup(
      <PermissionGate user={null} permission={PERMISSIONS.GENERATE_RESUME}>
        <span>Protected Action</span>
      </PermissionGate>
    );
    expect(htmlNull).toBe('');

    // Even a bare { role: 0 } without server-derived capabilities must not grant UI access.
    const htmlBareRole = renderToStaticMarkup(
      <PermissionGate user={{ role: ROLES.ADMIN }} permission={PERMISSIONS.GENERATE_RESUME} fallback="hidden">
        <span>Protected Action</span>
      </PermissionGate>
    );
    expect(htmlBareRole).toBe('');

    // Missing permission clause also fails closed.
    const htmlNoClause = renderToStaticMarkup(
      <PermissionGate user={{ role: ROLES.ADMIN, capabilities: Object.values(PERMISSIONS) }}>
        <span>Protected Action</span>
      </PermissionGate>
    );
    expect(htmlNoClause).toBe('');
  });

  it('supports single permission, compound allOf, and compound anyOf clauses', () => {
    const user = {
      role: ROLES.USER,
      capabilities: [PERMISSIONS.VIEW_OWN_PROFILE, PERMISSIONS.GENERATE_RESUME],
    };

    const singleAllowed = renderToStaticMarkup(
      <PermissionGate user={user} permission={PERMISSIONS.GENERATE_RESUME}>
        <span>Generator</span>
      </PermissionGate>
    );
    expect(singleAllowed).toContain('Generator');

    const allOfAllowed = renderToStaticMarkup(
      <PermissionGate
        user={user}
        allOf={[PERMISSIONS.VIEW_OWN_PROFILE, PERMISSIONS.GENERATE_RESUME]}
      >
        <span>Both Granted</span>
      </PermissionGate>
    );
    expect(allOfAllowed).toContain('Both Granted');

    const allOfDenied = renderToStaticMarkup(
      <PermissionGate
        user={user}
        allOf={[PERMISSIONS.VIEW_OWN_PROFILE, PERMISSIONS.PARSE_RESUME]}
        fallback="hidden"
      >
        <span>Both Granted</span>
      </PermissionGate>
    );
    expect(allOfDenied).toBe('');

    const anyOfAllowed = renderToStaticMarkup(
      <PermissionGate
        user={user}
        anyOf={[PERMISSIONS.PARSE_RESUME, PERMISSIONS.GENERATE_RESUME]}
      >
        <span>At Least One</span>
      </PermissionGate>
    );
    expect(anyOfAllowed).toContain('At Least One');

    const anyOfDenied = renderToStaticMarkup(
      <PermissionGate
        user={user}
        anyOf={[PERMISSIONS.PARSE_RESUME, PERMISSIONS.VIEW_USERS]}
        fallback="simple"
      >
        <span>At Least One</span>
      </PermissionGate>
    );
    expect(anyOfDenied).not.toContain('At Least One');
    expect(anyOfDenied).toContain('Access Restricted');
  });

  it('renders the requested denial fallback variants', () => {
    const user = { role: ROLES.USER, capabilities: [] };

    const hiddenHtml = renderToStaticMarkup(
      <PermissionGate user={user} permission={PERMISSIONS.PARSE_RESUME} fallback="hidden">
        <span>Upload</span>
      </PermissionGate>
    );
    expect(hiddenHtml).toBe('');

    const simpleHtml = renderToStaticMarkup(
      <PermissionGate user={user} permission={PERMISSIONS.PARSE_RESUME} fallback="simple">
        <span>Upload</span>
      </PermissionGate>
    );
    expect(simpleHtml).toContain('Access Restricted');
    expect(simpleHtml).not.toContain('Upload');

    const compactHtml = renderToStaticMarkup(
      <PermissionGate user={user} permission={PERMISSIONS.PARSE_RESUME} fallback="compact">
        <span>Upload</span>
      </PermissionGate>
    );
    expect(compactHtml).toContain('data-variant="compact"');
    expect(compactHtml).toContain('Locked:');
  });

  it('stays consistent with live DB policy revocations even when compile-time constants grant the permission', async () => {
    // Compile-time ROLE_PERMISSIONS[ROLES.USER] includes GENERATE_RESUME,
    // but the live DB role only grants VIEW_OWN_PROFILE.
    const { capabilities } = await getEffectivePermissionsDB({ role: ROLES.USER });
    const user = { role: ROLES.USER, capabilities };

    const htmlDenied = renderToStaticMarkup(
      <PermissionGate user={user} permission={PERMISSIONS.GENERATE_RESUME} fallback="hidden">
        <span>Generate Button</span>
      </PermissionGate>
    );
    expect(htmlDenied).toBe('');

    // Once DB grants GENERATE_RESUME, PermissionGate reflects it immediately.
    roleState.docs = [
      { value: ROLES.ADMIN, isAdmin: true, permissions: ['ALL'] },
      {
        value: ROLES.USER,
        isAdmin: false,
        permissions: [PERMISSIONS.VIEW_OWN_PROFILE, PERMISSIONS.GENERATE_RESUME],
      },
    ];
    invalidateRoleCache();

    const updated = await getEffectivePermissionsDB({ role: ROLES.USER });
    const htmlAllowed = renderToStaticMarkup(
      <PermissionGate
        user={{ role: ROLES.USER, capabilities: updated.capabilities }}
        permission={PERMISSIONS.GENERATE_RESUME}
        fallback="hidden"
      >
        <span>Generate Button</span>
      </PermissionGate>
    );
    expect(htmlAllowed).toContain('Generate Button');
  });
});
