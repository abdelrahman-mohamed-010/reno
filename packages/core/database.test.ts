import { describe, expect, it } from 'vitest';
import { captureMode } from './capture-rules';
import { classify, defaultSettings } from './index';
import { databaseShellWrite, databaseToolWrite, describeMongo, describeRedis, describeSql } from './database';

describe('what SQL changes', () => {
  it.each([
    ['select * from orders where id = 1', undefined],
    ['begin; commit;', undefined],
    ['insert into public.orders (id) values (1)', { severity: 'change', title: 'Inserted into orders' }],
    ['update orders set paid = true where id = 7', { severity: 'change', title: 'Updated orders' }],
    ['update orders set paid = true', { severity: 'destructive', title: 'Updated every row in orders' }],
    ['delete from "orders" where created_at < now()', { severity: 'change', title: 'Deleted rows from orders' }],
    ['DELETE FROM orders', { severity: 'destructive', title: 'Deleted every row in orders' }],
    ['drop table if exists sessions', { severity: 'destructive', title: 'Dropped table sessions' }],
    ['truncate table audit.events', { severity: 'destructive', title: 'Emptied audit.events' }],
    ['alter table users drop column email', { severity: 'destructive', title: 'Dropped a column from users' }],
    ['alter table users add column plan text', { severity: 'change', title: 'Changed table users' }],
    ['create index concurrently if not exists orders_paid on orders (paid)', { severity: 'change', title: 'Created index orders_paid' }],
    ['with old as (select id from orders) delete from orders where id in (select id from old)', { severity: 'change', title: 'Deleted rows from orders' }],
    ['-- tidy up\ninsert into a values (1); /* then */ drop table b;', { severity: 'destructive', title: 'Dropped table b and 1 more change' }],
  ])('%s', (sql, expected) => expect(describeSql(sql)).toEqual(expected === undefined ? undefined : expect.objectContaining(expected)));
});

describe('MongoDB and Redis', () => {
  it('reads changes from a mongosh script', () => {
    expect(describeMongo('db.orders.deleteMany({})')).toMatchObject({ severity: 'destructive', title: 'Deleted every document in orders' });
    expect(describeMongo('db.orders.deleteMany({ status: "test" })')).toMatchObject({ severity: 'change' });
    expect(describeMongo('db.sessions.drop()')).toMatchObject({ severity: 'destructive', title: 'Dropped collection sessions' });
    expect(describeMongo('db.orders.find({})')).toBeUndefined();
  });

  it('reads changes from a Redis command', () => {
    expect(describeRedis('FLUSHALL')).toMatchObject({ severity: 'destructive', title: 'Cleared every key' });
    expect(describeRedis('set feature:checkout on')).toMatchObject({ severity: 'change', title: 'Changed feature:checkout' });
    expect(describeRedis('GET feature:checkout')).toBeUndefined();
  });
});

describe('database writes in shell commands', () => {
  it('records only databases that are not on this machine', () => {
    expect(databaseShellWrite('psql -c "delete from orders"')).toBeUndefined();
    expect(databaseShellWrite('psql -h localhost -c "delete from orders"')).toBeUndefined();
    expect(databaseShellWrite('psql -h db -c "delete from orders"')).toBeUndefined();
    expect(databaseShellWrite('psql postgres://app@db.acme.supabase.co:5432/postgres -c "select 1"')).toBeUndefined();
    expect(databaseShellWrite('psql "postgres://app:secret@db.acme.supabase.co:5432/postgres" -c "delete from orders"')).toMatchObject({
      severity: 'destructive', title: 'Deleted every row in orders', database: 'supabase', target: 'db.acme.supabase.co/postgres', statement: 'delete from orders',
    });
  });

  it('names production when the host says so', () => {
    expect(databaseShellWrite('psql -h prod-db.acme.internal -d app -c "update orders set paid = true where id = 7"'))
      .toMatchObject({ severity: 'change', database: 'postgres', environment: 'production' });
    expect(databaseShellWrite('mysql -h staging.mysql.acme.com -e "DROP TABLE carts" shop'))
      .toMatchObject({ severity: 'destructive', database: 'mysql', environment: 'staging' });
  });

  it('reads mongosh and redis-cli', () => {
    expect(databaseShellWrite('mongosh "mongodb+srv://app@cluster0.acme.mongodb.net/shop" --eval "db.carts.drop()"'))
      .toMatchObject({ severity: 'destructive', database: 'mongodb', title: 'Dropped collection carts' });
    expect(databaseShellWrite('redis-cli -h cache.acme.com FLUSHALL')).toMatchObject({ severity: 'destructive', database: 'redis' });
    expect(databaseShellWrite('redis-cli FLUSHALL')).toBeUndefined();
  });

  it('records migration tools only when they reach a shared database', () => {
    expect(databaseShellWrite('npx prisma migrate deploy')).toMatchObject({ severity: 'change', database: 'prisma', title: 'Applied migrations with Prisma' });
    expect(databaseShellWrite('npx prisma migrate reset --force')).toBeUndefined();
    expect(databaseShellWrite('DATABASE_URL=postgres://app@ep-cool.neon.tech/app npx prisma migrate reset --force'))
      .toMatchObject({ severity: 'destructive', database: 'neon', title: 'Reset the database with Prisma' });
    expect(databaseShellWrite('supabase db push')).toMatchObject({ severity: 'change', database: 'supabase' });
    expect(databaseShellWrite('supabase db reset')).toBeUndefined();
    expect(databaseShellWrite('supabase db reset --linked')).toMatchObject({ severity: 'destructive', title: 'Reset the Supabase database' });
    expect(databaseShellWrite('neonctl branches delete preview-12')).toMatchObject({ severity: 'destructive', title: 'Deleted Neon branch preview-12' });
    expect(databaseShellWrite('pscale deploy-request deploy shop 3')).toMatchObject({ severity: 'change', database: 'planetscale' });
    expect(databaseShellWrite('rails db:migrate')).toBeUndefined();
    expect(databaseShellWrite('RAILS_ENV=production bin/rails db:migrate')).toMatchObject({ severity: 'change', environment: 'production' });
  });
});

describe('database writes through MCP tools', () => {
  it('records writes to hosted databases and skips reads', () => {
    expect(databaseToolWrite('mcp__supabase__execute_sql', { project_id: 'acme', query: 'select * from orders' })).toBeUndefined();
    expect(databaseToolWrite('mcp__supabase__list_tables', { project_id: 'acme' })).toBeUndefined();
    expect(databaseToolWrite('mcp__supabase__execute_sql', { project_id: 'acme', query: 'delete from carts where id = 3' }))
      .toMatchObject({ severity: 'change', database: 'supabase', title: 'Deleted rows from carts', statement: 'delete from carts where id = 3' });
    expect(databaseToolWrite('mcp__supabase__apply_migration', { name: 'drop_legacy', query: 'drop table legacy_orders' }))
      .toMatchObject({ severity: 'destructive', title: 'Applied migration drop_legacy' });
    expect(databaseToolWrite('mcp__neon__delete_branch', { projectId: 'acme', branchId: 'preview-12' }))
      .toMatchObject({ severity: 'destructive', title: 'Deleted Neon branch preview-12' });
    expect(databaseToolWrite('mcp__neon__run_sql_transaction', { sqlStatements: ['insert into a values (1)', 'update b set c = 1 where id = 2'] }))
      .toMatchObject({ severity: 'change', database: 'neon' });
    expect(databaseToolWrite('mcp__slack__post_message', { text: 'drop table x' })).toBeUndefined();
  });

  it('keeps only schema and destructive changes, quietly, when the server doesn’t say where it points', () => {
    expect(databaseToolWrite('mcp__mongodb__delete-many', { database: 'shop', collection: 'carts', filter: {} }))
      .toMatchObject({ severity: 'change', database: 'mongodb', title: 'Deleted every document in carts' });
    expect(databaseToolWrite('mcp__mongodb__insert-many', { database: 'shop', collection: 'carts', documents: [] })).toBeUndefined();
    expect(databaseToolWrite('mcp__postgres__query', { sql: 'insert into orders values (1)' })).toBeUndefined();
    expect(databaseToolWrite('mcp__postgres__execute_sql', { sql: 'drop table orders' }))
      .toMatchObject({ severity: 'change', title: 'Dropped table orders', database: 'postgres' });
  });
});

describe('classifying a database write', () => {
  const capture = (refs: object, result: 'ok' | 'error' = 'ok') => ({ id: 'c', sessionId: 's', at: 1, kind: 'tool' as const, tool: 'mcp__supabase__execute_sql', result, refs });

  it('uses what the collector found, and puts destructive and production changes in front of the person', () => {
    expect(classify(capture({ database: 'supabase', target: 'acme', destructive: true, change: 'Deleted every row in orders' })))
      .toEqual({ app: 'database', type: 'destructive_change', title: 'Deleted every row in orders', destination: 'acme' });
    expect(classify(capture({ database: 'supabase', environment: 'production', change: 'Updated orders' })))
      .toMatchObject({ type: 'production_change', destination: 'Supabase' });
    expect(classify(capture({ database: 'supabase', change: 'Updated orders' }, 'error'))).toMatchObject({ title: 'Tried to update orders' });
    expect(classify(capture({}))).toBeNull();
    expect(captureMode(defaultSettings, 'database_destructive')).toBe('attention');
    expect(captureMode(defaultSettings, 'database_production')).toBe('attention');
    expect(captureMode(defaultSettings, 'database_change')).toBe('record');
    expect(captureMode({ ...defaultSettings, captureRules: { database_destructive: 'record' } }, 'database_destructive')).toBe('record');
  });
});
