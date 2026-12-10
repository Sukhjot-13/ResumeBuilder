'use client';

import {
  checkAllPermissions,
  checkAnyPermission,
  checkPermission,
  getPermissionMetadata,
} from '@/lib/accessControl';
import PremiumFeatureLock from './PremiumFeatureLock';
import AccessDenied from './AccessDenied';

/**
 * Presentation-layer wrapper that conditionally renders children based on
 * server-derived effective capabilities (`user.capabilities`).
 *
 * Security invariants (AGENTS.md §7–8):
 * - Never renders privileged children while `loading` is true or `user` is absent.
 * - Never falls back to compile-time role maps: evaluates strictly against
 *   server-derived `user.capabilities` via `accessControl`.
 * - Supports single `permission`, compound `allOf`, and compound `anyOf`.
 *
 * @param {object} props
 * @param {object|null} props.user - User payload from `/api/user/profile` (with `capabilities: string[]`).
 * @param {string} [props.permission] - Single required permission key.
 * @param {string[]} [props.allOf] - Every permission in the list must be held.
 * @param {string[]} [props.anyOf] - At least one permission in the list must be held.
 * @param {boolean} [props.loading=false] - While true, renders `loadingFallback` instead of children/denial.
 * @param {React.ReactNode} [props.loadingFallback=null] - Shown while permission state is unresolved.
 * @param {React.ReactNode} props.children - Content to render when permitted.
 * @param {'default' | 'compact' | 'hidden' | 'simple'} [props.fallback='default'] - Denial presentation.
 */
export default function PermissionGate({
  user,
  permission,
  allOf,
  anyOf,
  loading = false,
  loadingFallback = null,
  children,
  fallback = 'default',
}) {
  // Never flash privileged UI or lock upsells while capabilities are still resolving.
  if (loading) return loadingFallback;

  const hasClause =
    Boolean(permission) ||
    (Array.isArray(allOf) && allOf.length > 0) ||
    (Array.isArray(anyOf) && anyOf.length > 0);

  // Fail closed when no permission clause is specified or user is missing.
  if (!hasClause) return null;
  if (!user) return null;

  const singleOk = permission ? checkPermission(user, permission) : true;
  const allOk = Array.isArray(allOf) && allOf.length > 0 ? checkAllPermissions(user, allOf) : true;
  const anyOk = Array.isArray(anyOf) && anyOf.length > 0 ? checkAnyPermission(user, anyOf) : true;

  if (singleOk && allOk && anyOk) {
    return children;
  }

  if (fallback === 'hidden') {
    return null;
  }

  if (fallback === 'simple') {
    return <AccessDenied />;
  }

  const primaryPermission = permission || allOf?.[0] || anyOf?.[0];
  const metadata = primaryPermission ? getPermissionMetadata(primaryPermission) : null;

  return (
    <PremiumFeatureLock
      featureName={metadata?.name || 'Premium Feature'}
      description={metadata?.description}
      planName={metadata?.requiredPlan || 'PRO'}
      variant={fallback}
    />
  );
}
