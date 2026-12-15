// Create an owner, or rescue one who is locked out:
//
//   npm run admin:create -- <email> "<name>"                 (DATABASE_URL from .env)
//   node server/dist/admin/createOwner.js <email> "<name>"   (production container)
//
// Alternative to ADMIN_OWNER_EMAIL / ADMIN_OWNER_PASSWORD, and the only way
// back in when no owner can sign in.
// Start the server once beforehand: that is what creates the tables.
import { adminStore, USE_MEMORY } from '../db/adminStore.js';
import { hashPassword } from '../utils/password.js';
import { temporaryPassword } from './auth.js';

if (USE_MEMORY) {
  console.error(
    'No database: set DATABASE_URL (and not USE_MEMORY_DB=1).\n' +
      'For local in-memory development, set ADMIN_OWNER_EMAIL and ADMIN_OWNER_PASSWORD in .env.dev instead.',
  );
  process.exit(1);
}

const email = (process.argv[2] ?? '').trim().toLowerCase();
const name = (process.argv[3] ?? '').trim();
if (!/^\S+@\S+\.\S+$/.test(email) || !name) {
  console.error('Usage: npm run admin:create -- <email> "<name>"');
  process.exit(1);
}

const password = temporaryPassword();
const password_hash = await hashPassword(password);
const existing = await adminStore.getAdminByEmail(email);
if (existing) {
  await adminStore.updateAdmin(existing.id, {
    password_hash, must_change_password: true, role: 'owner', disabled: false,
  });
  await adminStore.deleteAdminSessions(existing.id);
  await adminStore.deletePasswordTokens(existing.id);
} else {
  await adminStore.createAdmin({ email, name, role: 'owner', password_hash, must_change_password: true });
}
await adminStore.addAudit({
  admin_id: null, admin_email: 'command line', action: existing ? 'Restored owner' : 'Created owner', detail: email,
});
console.log(`\n${existing ? 'Restored' : 'Created'} owner ${email}`);
console.log(`Temporary password: ${password}`);
console.log('Sign in at /#/admin. You will be asked to choose a new password.');
process.exit(0);
