import dotenv from 'dotenv';
dotenv.config();

import { MemoryDatabase } from './memory-database';

async function runSeed() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_SEED !== 'true') {
    console.error('[Seed] Refusing to seed demo data in production without ALLOW_PROD_SEED=true');
    process.exit(1);
  }

  const db = new MemoryDatabase();
  db.ensurePillarDataSeeded();
  db.saveToDisk();

  console.log('[Seed] Database seed completed successfully.');
  console.log(
    `[Seed] Profiles: ${db.profiles.size}, Orgs: ${db.organizations.size}, Calls: ${db.callEvents.size}, Campaigns: ${db.callingCampaigns.size}`
  );
}

runSeed().catch(err => {
  console.error('[Seed] Failed:', err);
  process.exit(1);
});
