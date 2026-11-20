// Database writes an agent makes through MCP tools and shell commands. Reads and databases on the person's own
// machine are never recorded: only changes that reach a shared database.

export const databases = ['postgres', 'supabase', 'neon', 'mysql', 'planetscale', 'mongodb', 'redis', 'prisma'] as const;
export type Database = typeof databases[number];
export const databaseNames: Record<Database, string> = {
  postgres: 'PostgreSQL', supabase: 'Supabase', neon: 'Neon', mysql: 'MySQL', planetscale: 'PlanetScale', mongodb: 'MongoDB', redis: 'Redis', prisma: 'Prisma',
};
export const isDatabase = (value: unknown): value is Database => databases.includes(value as Database);

// Hosted services always reach a shared database. A generic engine server doesn't say where it points.
const hosted = new Set<Database>(['supabase', 'neon', 'planetscale']);

export type Change = { severity: 'change' | 'destructive'; title: string; schema?: boolean };
export type Environment = 'production' | 'staging';

// ---------------------------------------------------------------------------------------------
// SQL

const identifier = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[\w$]+)`;
const qualified = String.raw`(${identifier}(?:\s*\.\s*${identifier})*)`;

function tableName(raw: string) {
  const parts = raw.split('.').map((part) => part.trim().replace(/^["\x60[]|["\x60\]]$/g, ''));
  return (parts.length > 1 && /^(?:public|dbo|main)$/i.test(parts[0]) ? parts.slice(1) : parts).join('.');
}

function splitSql(sql: string) {
  const text = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const parts: string[] = [];
  let quote = '';
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) { if (char === quote) quote = ''; continue; }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue; }
    if (char === ';') { parts.push(text.slice(start, index)); start = index + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

const objects = String.raw`(table|view|materialized view|schema|database|index|function|procedure|type|sequence|trigger|extension|policy|role|collection)`;

function sqlChange(statement: string): Change | 'read' | undefined {
  let sql = statement;
  // WITH … AS (…) DELETE/UPDATE/INSERT: the statement is what follows the common table expressions.
  if (/^with\b/i.test(sql)) {
    const main = /\b(insert\s+into|update|delete\s+from|merge\s+into)\b[\s\S]*$/i.exec(sql);
    if (!main) return 'read';
    sql = main[0];
  }
  if (/^(?:select|show|explain|describe|desc|values|table|pragma|\\)/i.test(sql)) return 'read';
  if (/^(?:begin|commit|end|rollback|start transaction|savepoint|release|set|reset|vacuum|analyze|listen|notify|use)\b/i.test(sql)) return undefined;
  let match: RegExpExecArray | null;
  if ((match = new RegExp(String.raw`^(?:insert|replace)\s+(?:ignore\s+)?into\s+${qualified}`, 'i').exec(sql))) return { severity: 'change', title: `Inserted into ${tableName(match[1])}` };
  if ((match = new RegExp(String.raw`^update\s+(?:only\s+)?${qualified}`, 'i').exec(sql))) {
    return /\bwhere\b/i.test(sql) ? { severity: 'change', title: `Updated ${tableName(match[1])}` }
      : { severity: 'destructive', title: `Updated every row in ${tableName(match[1])}` };
  }
  if ((match = new RegExp(String.raw`^delete\s+from\s+(?:only\s+)?${qualified}`, 'i').exec(sql))) {
    return /\bwhere\b/i.test(sql) ? { severity: 'change', title: `Deleted rows from ${tableName(match[1])}` }
      : { severity: 'destructive', title: `Deleted every row in ${tableName(match[1])}` };
  }
  if ((match = new RegExp(String.raw`^merge\s+into\s+${qualified}`, 'i').exec(sql))) return { severity: 'change', title: `Merged rows into ${tableName(match[1])}` };
  if ((match = new RegExp(String.raw`^truncate\s+(?:table\s+)?(?:only\s+)?${qualified}`, 'i').exec(sql))) return { severity: 'destructive', title: `Emptied ${tableName(match[1])}`, schema: false };
  if ((match = new RegExp(String.raw`^drop\s+${objects}\s+(?:concurrently\s+)?(?:if\s+exists\s+)?${qualified}`, 'i').exec(sql))) {
    return { severity: 'destructive', title: `Dropped ${match[1].toLowerCase()} ${tableName(match[2])}`, schema: true };
  }
  if ((match = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${qualified}`, 'i').exec(sql))) {
    return /\bdrop\s+(?:column\b|(?!constraint|default|not\b|identity|expression)\w)/i.test(sql)
      ? { severity: 'destructive', title: `Dropped a column from ${tableName(match[1])}`, schema: true }
      : { severity: 'change', title: `Changed table ${tableName(match[1])}`, schema: true };
  }
  if ((match = new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:unique\s+)?(?:temp(?:orary)?\s+)?${objects}\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?${qualified}`, 'i').exec(sql))) {
    return { severity: 'change', title: `Created ${match[1].toLowerCase()} ${tableName(match[2])}`, schema: true };
  }
  if (/^(?:grant|revoke)\b/i.test(sql)) return { severity: 'change', title: 'Changed database permissions', schema: true };
  if ((match = new RegExp(String.raw`^copy\s+${qualified}\s.*\bfrom\b`, 'i').exec(sql))) return { severity: 'change', title: `Loaded data into ${tableName(match[1])}` };
  if ((match = new RegExp(String.raw`^call\s+${qualified}`, 'i').exec(sql))) return { severity: 'change', title: `Ran procedure ${tableName(match[1])}` };
  // Anything else might change data: recorded rather than missed.
  return { severity: 'change', title: 'Ran SQL' };
}

/** The most important change in a block of SQL, or nothing when it only reads. */
export function describeSql(sql: string): Change | undefined {
  const changes = splitSql(sql).map(sqlChange).filter((change): change is Change => Boolean(change) && change !== 'read');
  if (!changes.length) return undefined;
  const main = changes.find(({ severity }) => severity === 'destructive') ?? changes.find(({ schema }) => schema) ?? changes[0];
  return changes.length > 1 ? { ...main, title: `${main.title} and ${changes.length - 1} more change${changes.length > 2 ? 's' : ''}` } : main;
}

// ---------------------------------------------------------------------------------------------
// MongoDB and Redis

const emptyFilter = /^\s*(?:\{\s*\})?\s*$/;

/** A mongosh script: `db.orders.deleteMany({})`, `db.sessions.drop()`. */
export function describeMongo(script: string): Change | undefined {
  if (/\bdb\.dropDatabase\s*\(/.test(script)) return { severity: 'destructive', title: 'Dropped the database', schema: true };
  const calls = [...script.matchAll(/\bdb\.(?:getCollection\(\s*["']([^"']+)["']\s*\)|([\w$]+))\.(\w+)\s*\(([^)]*)\)/g)]
    .map(([, quoted, plain, method, args]) => mongoChange(quoted ?? plain, method, args)).filter((change): change is Change => Boolean(change));
  return calls.find(({ severity }) => severity === 'destructive') ?? calls[0];
}

function mongoChange(collection: string, method: string, filter = ''): Change | undefined {
  const op = method.toLowerCase().replace(/[-_]/g, '');
  if (op === 'drop' || op === 'dropcollection') return { severity: 'destructive', title: `Dropped collection ${collection}`, schema: true };
  if (/^(?:deletemany|remove)$/.test(op)) {
    return emptyFilter.test(filter) ? { severity: 'destructive', title: `Deleted every document in ${collection}` } : { severity: 'change', title: `Deleted documents from ${collection}` };
  }
  if (op === 'deleteone' || op === 'findoneanddelete') return { severity: 'change', title: `Deleted documents from ${collection}` };
  if (/^insert(?:one|many)?$/.test(op)) return { severity: 'change', title: `Inserted into ${collection}` };
  if (/^(?:update(?:one|many)?|replaceone|findoneandupdate|findoneandreplace|bulkwrite)$/.test(op)) {
    return /many$/.test(op) && emptyFilter.test(filter) ? { severity: 'destructive', title: `Updated every document in ${collection}` } : { severity: 'change', title: `Updated ${collection}` };
  }
  if (/^(?:createindex|createcollection|renamecollection|dropindex|dropindexes)$/.test(op)) {
    return { severity: op.startsWith('drop') ? 'destructive' : 'change', title: `${op.startsWith('drop') ? 'Dropped an index on' : 'Changed collection'} ${collection}`, schema: true };
  }
}

/** A Redis command: `FLUSHALL`, `DEL session:42`. */
export function describeRedis(command: string): Change | undefined {
  const [verb = '', key] = command.trim().split(/\s+/);
  const name = verb.toUpperCase();
  if (/^(?:FLUSHALL|FLUSHDB)$/.test(name)) return { severity: 'destructive', title: 'Cleared every key' };
  if (/^(?:DEL|UNLINK|GETDEL|HDEL|SREM|ZREM|LREM|XDEL)$/.test(name)) return { severity: 'change', title: key ? `Deleted ${key}` : 'Deleted keys' };
  if (/^(?:SET\w*|MSET\w*|HSET\w*|HMSET|LPUSH\w*|RPUSH\w*|LSET|SADD|ZADD|XADD|INCR\w*|DECR\w*|APPEND|EXPIRE\w*|PEXPIRE\w*|PERSIST|RENAME\w*|JSON\.SET|JSON\.DEL)$/.test(name)) {
    return { severity: 'change', title: key ? `Changed ${key}` : 'Changed keys' };
  }
}

// ---------------------------------------------------------------------------------------------
// Where a database is

const loopback = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal)$/i;

/** A host is on this machine when it is a loopback address, a socket path, or a one-word Docker service name. */
export function localHost(host: string) {
  const plain = host.replace(/:\d+$/, '').trim();
  return !plain || loopback.test(plain) || plain.startsWith('/') || !plain.includes('.') && !plain.includes(':');
}

export function hostedDatabase(host: string): Database | undefined {
  if (/\.supabase\.(?:co|com)$/i.test(host)) return 'supabase';
  if (/\.neon\.tech$/i.test(host)) return 'neon';
  if (/(?:\.psdb\.cloud|\.connect\.psdb\.cloud|planetscale)/i.test(host)) return 'planetscale';
  if (/\.mongodb\.net$/i.test(host)) return 'mongodb';
}

export function environmentOf(...names: (string | undefined)[]): Environment | undefined {
  const text = names.filter(Boolean).join(' ').toLowerCase();
  if (/(?:^|[^a-z])(?:prod|production|prd)(?:[^a-z]|$)/.test(text)) return 'production';
  if (/(?:^|[^a-z])(?:staging|stage|stg)(?:[^a-z]|$)/.test(text)) return 'staging';
}

/** The host and database name in a connection string, never its credentials. */
export function connectionTarget(url: string): { host: string; name?: string } | undefined {
  const match = /^(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/(?:[^@/\s]*@)?([^/?\s,]+)(?:\/([\w.-]+))?/i.exec(url.trim());
  if (match) return { host: match[1].replace(/:\d+$/, ''), name: match[2] };
  const host = /(?:^|\s)host=([^\s'"]+)/i.exec(url)?.[1];
  return host ? { host, name: /(?:^|\s)dbname=([^\s'"]+)/i.exec(url)?.[1] } : undefined;
}

// ---------------------------------------------------------------------------------------------
// Shell commands

export type DatabaseWrite = Change & { database?: Database; target?: string; environment?: Environment; statement?: string; command: string };

function words(source: string): string[] {
  return (source.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? []).map((arg) =>
    /^'.*'$/s.test(arg) ? arg.slice(1, -1).replaceAll("''", "'") : /^".*"$/s.test(arg) ? arg.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : arg);
}

function option(args: string[], names: string[]) {
  const values: string[] = [];
  args.forEach((arg, index) => {
    for (const name of names) {
      if (arg === name && args[index + 1] !== undefined) values.push(args[index + 1]);
      else if (name.startsWith('--') && arg.startsWith(`${name}=`)) values.push(arg.slice(name.length + 1));
      else if (!name.startsWith('--') && arg.startsWith(name) && arg.length > name.length) values.push(arg.slice(name.length));
    }
  });
  return values;
}

function place(host: string, name?: string, engine?: Database) {
  const database = hostedDatabase(host) ?? engine;
  return { database, target: name ? `${host}/${name}` : host, environment: environmentOf(host, name) };
}

const runner = String.raw`^(?:(?:npx|bunx|pnpm\s+(?:dlx|exec)|yarn(?:\s+dlx)?|pnpm)\s+)?`;

/** A database write in one shell statement, when it reaches a database that isn't on this machine. */
export function databaseShellWrite(source: string): DatabaseWrite | undefined {
  const env = new Map([...source.matchAll(/(?:^|\s)([A-Z_]+)=("[^"]*"|'[^']*'|\S+)(?=\s)/g)].map(([, key, value]) => [key, value.replace(/^(["'])(.*)\1$/, '$2')]));
  const command = source.replace(/^(?:\s*[A-Z_]+=("[^"]*"|'[^']*'|\S+)\s+)+/, '').trim();
  const args = words(command);
  const tool = args[0]?.toLowerCase().replace(/\.exe$/, '');
  const inline = env.get('DATABASE_URL') ?? env.get('DB_URL') ?? env.get('POSTGRES_URL');
  const fromEnv = inline ? connectionTarget(inline) : undefined;

  if (tool === 'psql') {
    const url = args.slice(1).find((arg) => /^postgres(?:ql)?:\/\/|(?:^|\s)host=/.test(arg));
    const target = url ? connectionTarget(url) : undefined;
    const host = target?.host ?? option(args, ['-h', '--host'])[0] ?? (env.get('PGHOST'));
    if (!host || localHost(host)) return;
    const sql = option(args, ['-c', '--command']).join(';\n');
    const file = option(args, ['-f', '--file'])[0];
    const change = sql ? describeSql(sql) : file ? { severity: 'change' as const, title: `Ran ${file.split(/[\\/]/).pop()}` } : undefined;
    if (!change) return;
    return { ...change, ...place(host, target?.name ?? option(args, ['-d', '--dbname'])[0], 'postgres'), statement: sql || undefined, command: 'psql' };
  }
  if (tool === 'mysql' || tool === 'mariadb') {
    const host = option(args, ['-h', '--host'])[0];
    if (!host || localHost(host)) return;
    const sql = option(args, ['-e', '--execute']).join(';\n');
    const change = sql ? describeSql(sql) : undefined;
    if (!change) return;
    return { ...change, ...place(host, option(args, ['-D', '--database'])[0] ?? args.at(-1)?.match(/^[\w-]+$/)?.[0], 'mysql'), statement: sql, command: 'mysql' };
  }
  if (tool === 'mongosh' || tool === 'mongo') {
    const url = args.slice(1).find((arg) => /^mongodb(?:\+srv)?:\/\//.test(arg));
    const target = url ? connectionTarget(url) : undefined;
    const host = target?.host ?? option(args, ['--host'])[0];
    if (!host || localHost(host)) return;
    const script = option(args, ['--eval']).join('\n');
    const change = script ? describeMongo(script) : undefined;
    if (!change) return;
    return { ...change, ...place(host, target?.name, 'mongodb'), statement: script, command: 'mongosh' };
  }
  if (tool === 'redis-cli') {
    const url = option(args, ['-u'])[0];
    const host = (url ? connectionTarget(url)?.host : undefined) ?? option(args, ['-h'])[0];
    if (!host || localHost(host)) return;
    const rest = args.slice(1).filter((arg, index, all) => !arg.startsWith('-') && !/^-(?:h|p|a|u|n|-user|-pass)$/.test(all[index - 1] ?? ''));
    const statement = rest.join(' ');
    const change = describeRedis(statement);
    if (!change) return;
    return { ...change, ...place(host, undefined, 'redis'), statement, command: 'redis-cli' };
  }
  const prisma = new RegExp(String.raw`${runner}prisma\s+(migrate\s+(?:deploy|reset)|db\s+push)\b`, 'i').exec(command);
  if (prisma) {
    const action = prisma[1].toLowerCase().replace(/\s+/g, ' ');
    // migrate deploy is for shared databases. reset and push usually hit a local one, unless the command names another.
    if (action !== 'migrate deploy' && (!fromEnv || localHost(fromEnv.host))) return;
    if (fromEnv && localHost(fromEnv.host)) return;
    const destructive = action === 'migrate reset' || /--accept-data-loss\b/.test(command);
    const where: { database?: Database; target?: string; environment?: Environment } = fromEnv ? place(fromEnv.host, fromEnv.name)
      : { environment: environmentOf(env.get('NODE_ENV'), env.get('APP_ENV')) };
    const title = action === 'migrate deploy' ? 'Applied migrations with Prisma' : action === 'migrate reset' ? 'Reset the database with Prisma' : 'Pushed the Prisma schema';
    return { severity: destructive ? 'destructive' : 'change', title, schema: true, ...where, database: where.database ?? 'prisma', command: `prisma ${action}` };
  }
  const supabase = new RegExp(String.raw`${runner}supabase\s+db\s+(push|reset)\b`, 'i').exec(command);
  if (supabase) {
    const reset = supabase[1].toLowerCase() === 'reset';
    const remote = /--linked\b/.test(command) || option(args, ['--db-url']).some((url) => !localHost(connectionTarget(url)?.host ?? ''));
    if (reset && !remote) return;
    if (!reset && /--local\b/.test(command)) return;
    return reset
      ? { severity: 'destructive', title: 'Reset the Supabase database', schema: true, database: 'supabase', command: 'supabase db reset' }
      : { severity: 'change', title: 'Pushed migrations to Supabase', schema: true, database: 'supabase', command: 'supabase db push' };
  }
  const neon = new RegExp(String.raw`${runner}(?:neonctl|neon)\s+(branches?|databases?|projects?)\s+(delete|reset|restore|create)\b\s*([^\s-][^\s]*)?`, 'i').exec(command);
  if (neon) {
    const object = neon[1].replace(/e?s$/i, '').toLowerCase();
    const verb = neon[2].toLowerCase();
    const name = neon[3];
    const destructive = verb !== 'create';
    const past = { delete: 'Deleted', reset: 'Reset', restore: 'Restored', create: 'Created' }[verb as 'delete'];
    return { severity: destructive ? 'destructive' : 'change', title: `${past} Neon ${object}${name ? ` ${name}` : ''}`, schema: true, database: 'neon',
      target: name, environment: environmentOf(name), command: `neonctl ${object} ${verb}` };
  }
  const pscale = /^pscale\s+(branch|database|deploy-request)\s+(delete|deploy|create)\b\s*([^\s-]\S*)?\s*([^\s-]\S*)?/i.exec(command);
  if (pscale) {
    const [, object, verb, first, second] = pscale.map((part) => part?.toLowerCase()) as string[];
    if (object === 'deploy-request' && verb !== 'deploy') return;
    if (verb === 'create' && object !== 'branch') return;
    const title = object === 'deploy-request' ? `Deployed a PlanetScale deploy request${first ? ` to ${first}` : ''}`
      : `${verb === 'delete' ? 'Deleted' : 'Created'} PlanetScale ${object} ${object === 'branch' ? second ?? '' : first ?? ''}`.trim();
    return { severity: verb === 'delete' ? 'destructive' : 'change', title, schema: true, database: 'planetscale', target: first,
      environment: environmentOf(first, second), command: `pscale ${object} ${verb}` };
  }
  const rails = /^(?:bin\/)?(?:rails|rake)\s+db:(migrate|rollback|schema:load|seed|drop|reset|setup)\b/i.exec(command);
  if (rails) {
    const environment = environmentOf(env.get('RAILS_ENV'), env.get('RACK_ENV'));
    if (!environment) return;
    const task = rails[1].toLowerCase();
    const destructive = /^(?:drop|reset|schema:load)$/.test(task);
    const titles: Record<string, string> = { migrate: 'Ran Rails migrations', rollback: 'Rolled back a Rails migration', 'schema:load': 'Loaded the Rails schema',
      seed: 'Seeded the database', drop: 'Dropped the database', reset: 'Reset the database', setup: 'Set up the database' };
    return { severity: destructive ? 'destructive' : 'change', title: titles[task], schema: task !== 'seed', environment, command: `rails db:${task}` };
  }
}

// ---------------------------------------------------------------------------------------------
// MCP tools

/** Which database an MCP server works with, from its name, such as mcp__supabase__… or mcp__claude_ai_Neon__…. */
export function mcpDatabase(tool: string): Database | undefined {
  const server = /^mcp__(.+?)__/i.exec(tool)?.[1].toLowerCase() ?? '';
  if (/supabase/.test(server)) return 'supabase';
  if (/neon/.test(server)) return 'neon';
  if (/planetscale|pscale/.test(server)) return 'planetscale';
  if (/mongo/.test(server)) return 'mongodb';
  if (/redis|upstash/.test(server)) return 'redis';
  if (/prisma/.test(server)) return 'prisma';
  if (/mysql|mariadb/.test(server)) return 'mysql';
  if (/postgres|(?:^|[^a-z])pg(?:[^a-z]|$)/.test(server)) return 'postgres';
}

const text = (value: unknown) => typeof value === 'string' ? value : undefined;

/** A database write through an MCP tool, or nothing for reads and calls Reno can't place on a shared database. */
export function databaseToolWrite(tool: string, input: Record<string, unknown>): DatabaseWrite | undefined {
  const database = mcpDatabase(tool);
  if (!database) return;
  const name = (tool.split('__').at(-1) ?? '').toLowerCase().replace(/-/g, '_');
  if (/^(?:list|get|describe|search|find|count|aggregate|explain|fetch|show|inspect|read|check|generate|search_docs)(?:_|$)/.test(name)) return;
  const statements = Array.isArray(input.sqlStatements) ? input.sqlStatements.filter((part): part is string => typeof part === 'string').join(';\n') : undefined;
  const sql = text(input.sql) ?? text(input.query) ?? text(input.statement) ?? statements;
  const subject = text(input.branchName) ?? text(input.branch_name) ?? text(input.branch) ?? text(input.branchId) ?? text(input.branch_id) ??
    text(input.projectName) ?? text(input.project_name) ?? text(input.projectId) ?? text(input.project_id) ?? text(input.name);
  const environment = environmentOf(subject, text(input.database), text(input.databaseName));
  const known = hosted.has(database);
  let change: Change | undefined;
  if (/migrat/.test(name)) {
    if (/^prepare/.test(name)) return;
    const migration = text(input.name) ?? text(input.migrationName);
    const inner = sql ? describeSql(sql) : undefined;
    change = { severity: inner?.severity ?? 'change', title: migration ? `Applied migration ${migration}` : 'Applied a migration', schema: true };
  } else if (/(?:^|_)(?:delete|drop|reset|restore|remove|pause)_(?:branch|project|database|db)(?:es|s)?$/.test(name) || /^(?:reset_from_parent|reset_branch)$/.test(name)) {
    const verb = name.split('_')[0];
    const past = { delete: 'Deleted', drop: 'Dropped', reset: 'Reset', restore: 'Restored', remove: 'Removed', pause: 'Paused' }[verb] ?? 'Changed';
    const object = /project/.test(name) ? 'project' : /database|db/.test(name) ? 'database' : 'branch';
    change = { severity: 'destructive', title: `${past} ${databaseNames[database]} ${object}${subject ? ` ${subject}` : ''}`, schema: true };
  } else if (/^(?:create|merge|rebase|restore)_(?:branch|project|database)/.test(name)) {
    change = { severity: 'change', title: `${name.startsWith('create') ? 'Created' : name.startsWith('merge') ? 'Merged' : 'Changed'} ${databaseNames[database]} ${name.split('_')[1]}${subject ? ` ${subject}` : ''}`, schema: true };
  } else if (database === 'mongodb') {
    const collection = text(input.collection) ?? text(input.collectionName) ?? 'a collection';
    if (name === 'drop_database') change = { severity: 'destructive', title: 'Dropped the database', schema: true };
    else change = mongoChange(collection, name, typeof input.filter === 'object' && input.filter ? JSON.stringify(input.filter) : text(input.filter));
  } else if (database === 'redis') {
    const args = [text(input.key), text(input.name)].filter(Boolean).join(' ');
    change = describeRedis(`${name.toUpperCase().replace(/^HASH_/, 'H')} ${args}`);
  } else if (sql) {
    change = describeSql(sql);
  }
  if (!change) return;
  // A generic engine server doesn't say where it points: only schema and destructive changes are kept, quietly.
  if (!known && !environment) {
    if (change.severity !== 'destructive' && !change.schema) return;
    return { ...change, severity: 'change', database, statement: sql, command: name };
  }
  return { ...change, database, target: subject, environment, statement: sql, command: name };
}

/** The capture category of a database write. */
export function databaseType(write: Pick<DatabaseWrite, 'severity' | 'environment'>) {
  return write.severity === 'destructive' ? 'destructive_change' : write.environment === 'production' ? 'production_change' : 'change';
}

/** The database an action changed, as people read it: "Supabase", or "Database" when Reno can't tell. */
export const databaseLabel = (refs: { database?: Database }) => refs.database ? databaseNames[refs.database] : 'Database';

/** The logo an action shows: the database it changed, or its app. */
export const serviceOf = (item: { app: string; refs: { database?: Database } }) => item.app === 'database' ? item.refs.database ?? 'database' : item.app;
