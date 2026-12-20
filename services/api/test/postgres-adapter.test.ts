import { describe, it, expect, vi, afterEach } from 'vitest';
import { PostgresDatabase, QueryablePool } from '../src/db/postgres-database';
import { getDatabase, closeDatabase } from '../src/db';

function makeMockPool(handler: (sql: string, params?: any[]) => { rows: any[]; rowCount?: number | null }) {
  const calls: Array<{ sql: string; params?: any[] }> = [];
  const end = vi.fn().mockResolvedValue(undefined);
  const pool: QueryablePool = {
    query: vi.fn(async (sql: string, params?: any[]) => {
      calls.push({ sql, params });
      const res = handler(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    }),
    end
  };
  return { pool, calls, end };
}

describe('PostgresDatabase adapter', () => {
  afterEach(async () => {
    delete process.env.DATABASE_URL;
    delete process.env.USE_MEMORY_DB;
    await closeDatabase();
  });

  it('strips passwordHash from findProfileById and includes it on findProfileByIdentifier', async () => {
    const row = {
      id: '22222222-2222-2222-2222-222222222201',
      email: 'owner@acme.com',
      username: 'owner',
      full_name: 'Owner',
      is_super_admin: false,
      password_hash: '$2a$10$hash',
      created_at: new Date(),
      updated_at: new Date()
    };
    const { pool, calls } = makeMockPool(() => ({ rows: [row] }));
    const db = new PostgresDatabase(pool);

    const safe = await db.findProfileById(row.id);
    expect((safe as any).passwordHash).toBeUndefined();
    expect(calls[0].params).toEqual([row.id]);

    const auth = await db.findProfileByIdentifier('owner@acme.com');
    expect(auth?.passwordHash).toBe('$2a$10$hash');
    expect(calls[1].sql).toContain('LOWER(email)');
    expect(calls[1].sql).toContain('LOWER(username)');
  });

  it('uses exact lowercase slug match and tenant predicates for deleteWebhook', async () => {
    const { pool, calls } = makeMockPool(sql => {
      if (sql.includes('DELETE FROM webhooks')) return { rows: [], rowCount: 1 };
      return {
        rows: [
          {
            id: 'org-1',
            name: 'Acme',
            slug: 'acme',
            timezone: 'UTC',
            retention_days: 90,
            mask_phone_numbers: false,
            max_devices: 25,
            created_at: new Date(),
            updated_at: new Date()
          }
        ]
      };
    });
    const db = new PostgresDatabase(pool);

    const org = await db.getOrganizationBySlug('Acme');
    expect(org?.slug).toBe('acme');
    expect(calls[0].sql).toContain('LOWER(slug) = LOWER($1)');

    const deleted = await db.deleteWebhook('org-1', 'wh-1');
    expect(deleted).toBe(true);
    expect(calls[1].sql).toContain('organization_id = $1 AND id = $2');
    expect(calls[1].params).toEqual(['org-1', 'wh-1']);
  });

  it('filters mock and >180 km/h GPS jumps when computing route distance and preserves 0% battery', async () => {
    const base = Date.parse('2026-12-20T09:00:00.000Z');
    const { pool } = makeMockPool(sql => {
      if (sql.includes('FROM organization_memberships m')) {
        return { rows: [{ full_name: 'Rahul' }] };
      }
      if (sql.includes('FROM location_pings')) {
        return {
          rows: [
            {
              id: 'p1',
              organization_id: 'org-1',
              employee_id: 'emp-1',
              latitude: 12.9344,
              longitude: 77.619,
              accuracy_meters: 10,
              battery_level: 0,
              is_mock_location: false,
              recorded_at: new Date(base).toISOString()
            },
            {
              id: 'p2',
              organization_id: 'org-1',
              employee_id: 'emp-1',
              latitude: 19.076,
              longitude: 72.8777,
              accuracy_meters: 10,
              battery_level: 50,
              is_mock_location: true,
              recorded_at: new Date(base + 60000).toISOString()
            },
            {
              id: 'p3',
              organization_id: 'org-1',
              employee_id: 'emp-1',
              latitude: 12.9444,
              longitude: 77.619,
              accuracy_meters: 10,
              battery_level: 40,
              is_mock_location: false,
              recorded_at: new Date(base + 300000).toISOString()
            }
          ]
        };
      }
      return { rows: [] };
    });

    const db = new PostgresDatabase(pool);
    const route = await db.getAgentRoute('org-1', 'emp-1', '2026-12-20');
    expect(route.pings[0].batteryLevel).toBe(0);
    // ~1.11 km between 12.9344 and 12.9444; Mumbai mock jump must be ignored
    expect(route.totalDistanceKm).toBeGreaterThan(0.9);
    expect(route.totalDistanceKm).toBeLessThan(1.5);
  });

  it('closes underlying pool cleanly and respects DATABASE_URL selection', async () => {
    const { pool, end } = makeMockPool(() => ({ rows: [] }));
    const db = new PostgresDatabase(pool);
    await db.close();
    expect(end).toHaveBeenCalledTimes(1);

    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/teletrack';
    process.env.USE_MEMORY_DB = 'false';
    const selected = getDatabase();
    expect(selected).toBeInstanceOf(PostgresDatabase);
    await closeDatabase();
  });
});
