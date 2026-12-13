import 'dotenv/config';
import { getDatabase, queryOne, execute } from './db.js';
import { hashPassword, generateId } from './auth.js';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function escapeSql(val: string): string {
  return val.replace(/'/g, "''");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const email = String(args.email || '').trim().toLowerCase();
  const password = String(args.password || '');
  const displayName = String(args.name || 'System Administrator').trim();
  const sqlOnly = Boolean(args['sql-only']);

  if (!email || !email.includes('@')) {
    console.error('Usage: npm run admin:create -- --email admin@yourdomain.com --password YourStrongPassword --name "Admin" [--sql-only]');
    process.exit(1);
  }

  if (password.length < 8) {
    console.error('Error: Password must be at least 8 characters long.');
    process.exit(1);
  }

  const passwordHash = await hashPassword(password);
  const id = generateId('adm');
  const now = new Date().toISOString();

  if (sqlOnly) {
    const sql = `INSERT INTO admins (id, email, password_hash, display_name, role, created_at, updated_at) VALUES ('${escapeSql(id)}', '${escapeSql(email)}', '${escapeSql(passwordHash)}', '${escapeSql(displayName)}', 'superadmin', '${now}', '${now}');`;
    console.log('\nRun this command to create the administrator directly in Cloudflare D1 (tv-series-db):\n');
    console.log(`npx wrangler d1 execute tv-series-db --remote --command "${sql}"\n`);
    return;
  }

  const db = await getDatabase();
  const existing = queryOne<{ id: string }>(db, 'SELECT id FROM admins WHERE email = ?', [email]);
  if (existing) {
    execute(db, 'UPDATE admins SET password_hash = ?, display_name = ?, updated_at = ? WHERE id = ?', [
      passwordHash,
      displayName,
      now,
      existing.id,
    ]);
    console.log(`Updated existing administrator account: ${email}`);
  } else {
    execute(
      db,
      'INSERT INTO admins (id, email, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, email, passwordHash, displayName, 'superadmin', now, now]
    );
    console.log(`Created administrator account: ${email}`);
  }
}

main().catch((err) => {
  console.error('Failed to create administrator:', err);
  process.exit(1);
});
