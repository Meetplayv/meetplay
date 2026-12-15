// Storage for usage history, feedback and administration.
//
// Same backend choice as queries.ts. Both files implement the AdminStore
// interface, so a method missing from one is a compile error rather than
// something that works in dev and fails in production.
import type { AdminStore } from './adminTypes.js';

export const USE_MEMORY = !process.env.DATABASE_URL || process.env.USE_MEMORY_DB === '1';

export const adminStore: AdminStore = USE_MEMORY
  ? (await import('./adminMemory.js')).memoryAdminStore
  : (await import('./adminPg.js')).pgAdminStore;
