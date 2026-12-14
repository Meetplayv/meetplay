import type { AdminRole } from '../db/adminTypes.js';

// The one place that decides who sees what. Routes ask for a permission, never
// for a role, so changing a role means editing this table and nothing else.
export type Permission =
  | 'insights.view'
  | 'feedback.view'
  /** See who wrote the feedback. Without it, names are never sent. */
  | 'feedback.identity'
  | 'feedback.manage'
  | 'users.view'
  | 'export'
  | 'team.manage';

export const ROLES: Record<AdminRole, Permission[]> = {
  owner: [
    'insights.view', 'feedback.view', 'feedback.identity', 'feedback.manage',
    'users.view', 'export', 'team.manage',
  ],
  manager: [
    'insights.view', 'feedback.view', 'feedback.identity', 'feedback.manage', 'users.view', 'export',
  ],
  support: ['feedback.view', 'feedback.identity', 'feedback.manage', 'users.view'],
  analyst: ['insights.view', 'feedback.view'],
};

export function can(role: AdminRole, permission: Permission): boolean {
  return ROLES[role]?.includes(permission) ?? false;
}
