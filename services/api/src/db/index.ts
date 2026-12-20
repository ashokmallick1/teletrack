import { IDatabase } from './types';
import { MemoryDatabase } from './memory-database';
import { PostgresDatabase } from './postgres-database';

let dbInstance: IDatabase | null = null;

export function getDatabase(): IDatabase {
  if (!dbInstance) {
    const databaseUrl = process.env.DATABASE_URL?.trim();
    const forceMemory = process.env.USE_MEMORY_DB === 'true';
    if (databaseUrl && !forceMemory) {
      console.log('[Database] Initializing PostgresDatabase adapter.');
      dbInstance = new PostgresDatabase(databaseUrl);
    } else {
      dbInstance = new MemoryDatabase();
    }
  }
  return dbInstance;
}

export async function closeDatabase(): Promise<void> {
  if (dbInstance && dbInstance instanceof PostgresDatabase) {
    await dbInstance.close();
  }
  dbInstance = null;
}

export { MemoryDatabase } from './memory-database';
export { PostgresDatabase } from './postgres-database';
export * from './types';
