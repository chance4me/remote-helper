import { eq } from 'drizzle-orm';
import { loadEnv, requireEnv } from '../env';
import { hashPassword } from '../server/auth';
import { closeDb, getDb } from './client';
import { users } from './schema';

loadEnv();

async function main() {
  const db = getDb();
  const email = requireEnv('ADMIN_EMAIL').toLowerCase();
  const password = requireEnv('ADMIN_PASSWORD');
  if (password.length < 10) throw new Error('ADMIN_PASSWORD must be at least 10 characters.');
  const name = process.env.ADMIN_NAME?.trim() || 'Admin';

  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) {
    console.log(`Admin ${email} already exists (role=${existing.role}, status=${existing.status}). Nothing changed.`);
  } else {
    await db.insert(users).values({
      email,
      name,
      passwordHash: await hashPassword(password),
      role: 'admin',
      status: 'active',
      approvedAt: new Date()
    });
    console.log(`Created admin ${email}. Log in at ${process.env.APP_URL ?? 'http://localhost:3000'}/login`);
  }
  await closeDb();
}

main().catch(async (err) => {
  console.error('Seed failed:', err?.message ?? err);
  await closeDb();
  process.exit(1);
});
