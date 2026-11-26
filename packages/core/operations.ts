// Money and production: what an agent does that can cost money or take production down, through shell commands and MCP
// tools. Stripe payments and subscriptions, DNS records, deleted cloud infrastructure, Terraform and Kubernetes changes,
// and published packages. Recorded without the service's credentials: Reno reads only what the agent ran and what the
// tool answered. Like database changes (database.ts), work that can't reach anything real is never recorded: Stripe's
// test mode, and a cluster, endpoint or registry on this machine. Reads never are.
import { commandEnvironment, commandOption as option, commandWords as words } from './command-line';
import { localHost } from './database';

export const operationServices = ['stripe', 'cloudflare', 'terraform', 'kubernetes', 'aws', 'gcloud', 'npm'] as const;
export type OperationService = typeof operationServices[number];
export const operationServiceNames: Record<OperationService, string> = {
  stripe: 'Stripe', cloudflare: 'Cloudflare', terraform: 'Terraform', kubernetes: 'Kubernetes', aws: 'AWS', gcloud: 'Google Cloud', npm: 'npm',
};
/** The name these changes go by in filters, capture rules and workflows. */
export const operationsName = 'Money and production';
/** The service an action changed, as people read it: "Stripe", or "Money and production" when Reno can't tell. */
export const operationLabel = (refs: { service?: OperationService }) => refs.service ? operationServiceNames[refs.service] : operationsName;
/** What it risks: money, a DNS record, infrastructure, or a release people install. */
export const operationKinds = ['payment', 'dns', 'infrastructure', 'release'] as const;
export type OperationKind = typeof operationKinds[number];

export type Operation = {
  service: OperationService; kind: OperationKind;
  /** What happened, as people read it: "Refunded a payment", "Deleted pod web-1". */
  title: string;
  /** It deleted or ended something: infrastructure, a DNS record, a subscription, a published version. */
  destructive?: boolean;
  /** Where, when the command says: a cluster, a DNS zone, a project. */
  target?: string;
  /** The command in a few words, such as "kubectl delete". */
  command: string;
};

/** The capture type of a money or production change: what it risks, and for infrastructure whether it deleted something. */
export function operationType({ kind, destructive }: { kind: OperationKind; destructive?: boolean }) {
  switch (kind) {
    case 'payment': return 'payment';
    case 'dns': return 'dns_change';
    case 'release': return 'release';
    case 'infrastructure': return destructive ? 'infra_destructive' : 'infra_change';
  }
}

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;
const article = (noun: string) => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
const singular = (noun: string) => noun.replace(/(?<=[a-z])s$/i, '');
const past: Record<string, string> = {
  create: 'Created', update: 'Changed', delete: 'Deleted', cancel: 'Canceled', confirm: 'Confirmed', capture: 'Captured', pay: 'Paid',
  void: 'Voided', finalize: 'Finalized', reverse: 'Reversed', close: 'Closed', resume: 'Resumed', remove: 'Removed', terminate: 'Terminated',
  deregister: 'Deregistered', purge: 'Purged', destroy: 'Destroyed',
};

function localUrl(value: string) {
  try { return localHost(new URL(value).hostname); } catch { return localHost(value); }
}

/** The command's words that aren't options or an option's value, after the program's name. Words after `--` go to another program. */
function positionals(args: string[], valueFlags: ReadonlySet<string>) {
  const found: string[] = [];
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') break;
    if (arg.startsWith('-')) { if (valueFlags.has(arg)) index += 1; continue; }
    found.push(arg);
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// Stripe

const stripeWrites = new Set(['create', 'update', 'delete', 'cancel', 'confirm', 'capture', 'pay', 'void', 'finalize', 'reverse', 'close', 'resume']);
/** Stripe's money moves, named the way people say them. Anything else reads like "Created a Stripe customer". */
const stripeTitles: Record<string, string> = {
  'refund create': 'Refunded a payment', 'charge create': 'Charged a card', 'charge capture': 'Captured a charge',
  'payment_intent create': 'Created a payment', 'payment_intent confirm': 'Confirmed a payment', 'payment_intent capture': 'Captured a payment',
  'payment_intent cancel': 'Canceled a payment', 'subscription create': 'Started a subscription', 'subscription update': 'Changed a subscription',
  'subscription cancel': 'Canceled a subscription', 'subscription delete': 'Canceled a subscription', 'subscription resume': 'Resumed a subscription',
  'invoice pay': 'Paid an invoice', 'invoice void': 'Voided an invoice', 'invoice finalize': 'Finalized an invoice', 'payout create': 'Sent a payout',
  'payout cancel': 'Canceled a payout', 'transfer create': 'Sent a transfer', 'transfer reverse': 'Reversed a transfer', 'dispute close': 'Accepted a dispute',
};
const endsSomething = new Set(['delete', 'cancel', 'void', 'reverse', 'close']);

function stripeOperation(object: string, verb: string, target?: string): Operation | undefined {
  if (!stripeWrites.has(verb) || !object) return;
  const noun = singular(object.toLowerCase().replace(/-/g, '_'));
  const title = stripeTitles[`${noun} ${verb}`] ?? `${past[verb]} ${article(`Stripe ${noun.replace(/_/g, ' ')}`)}`;
  return { service: 'stripe', kind: 'payment', title, destructive: endsSomething.has(verb) || noun === 'refund' || undefined, target, command: `stripe ${noun} ${verb}` };
}

function stripeShell(args: string[], env: Map<string, string>): Operation | undefined {
  // The CLI works in test mode unless it's told --live or given a live key. Test mode moves no money: it isn't recorded.
  const keys = [...option(args, ['--api-key']), env.get('STRIPE_API_KEY'), env.get('STRIPE_SECRET_KEY')];
  if (!args.includes('--live') && !keys.some((key) => /^(?:sk|rk)_live_/.test(key ?? ''))) return;
  const found = positionals(args, new Set(['--api-key', '--stripe-account', '--project-name', '-d', '--data', '-e', '--expand', '-c', '--color']));
  const [first = '', second = '', third = ''] = found.map((word) => word.toLowerCase());
  // A raw API call: `stripe post /v1/refunds -d charge=…`.
  if (first === 'post' || first === 'delete') {
    const [object = '', id, action] = second.replace(/^\/?v1\//, '').split('/').filter(Boolean);
    const verb = first === 'delete' ? 'delete' : action && stripeWrites.has(action) ? action : id ? 'update' : 'create';
    return stripeOperation(object, verb, id);
  }
  // `stripe refunds create`, `stripe subscriptions cancel sub_…`, or a resource in two words: `stripe checkout sessions create`.
  if (stripeWrites.has(second)) return stripeOperation(first, second, found[2]);
  if (stripeWrites.has(third)) return stripeOperation(`${first}_${second}`, third, found[3]);
}

function stripeTool(name: string, input: Record<string, unknown>, response: Record<string, unknown>): Operation | undefined {
  // Test mode moves no money. A reply that doesn't say is kept: Reno can't tell it was a test.
  if (response.livemode === false) return;
  const [verb = '', ...rest] = name.split('_');
  const target = text(input.subscription) ?? text(input.payment_intent) ?? text(input.charge) ?? text(input.invoice) ?? text(input.payout) ??
    text(input.dispute) ?? text(input.customer);
  return stripeOperation(rest.join('_'), verb, target);
}

// ---------------------------------------------------------------------------------------------
// DNS, wherever it's hosted: a wrong record takes a domain offline.

function dnsOperation(service: OperationService, verb: 'create' | 'update' | 'delete', record: string | undefined, zone: string | undefined, command: string): Operation {
  const done = verb === 'create' ? 'Added' : verb === 'delete' ? 'Deleted' : 'Changed';
  return { service, kind: 'dns', title: record ? `${done} DNS record ${record}` : `${done} ${verb === 'create' ? 'a DNS record' : 'DNS records'}`,
    destructive: verb === 'delete' || undefined, target: zone, command };
}

function flarectlShell(args: string[]): Operation | undefined {
  const [area, verb] = positionals(args, new Set(['--zone', '--name', '--type', '--content', '--ttl', '--id', '--proxy']));
  if (area !== 'dns') return;
  const kind = verb === 'delete' ? 'delete' : verb === 'create' ? 'create' : verb === 'update' || verb === 'create-or-update' ? 'update' : undefined;
  if (!kind) return;
  return dnsOperation('cloudflare', kind, option(args, ['--name'])[0], option(args, ['--zone'])[0], `flarectl dns ${verb}`);
}

/** What an MCP tool does, from its name: `delete_dns_record`, `dns_records_create`. */
function toolVerb(name: string): 'create' | 'update' | 'delete' | undefined {
  if (/^(?:delete|remove|destroy|purge|drop|terminate|uninstall)(?:_|$)|_(?:delete|remove|destroy)$/.test(name)) return 'delete';
  if (/^(?:create|add|new|import)(?:_|$)|_(?:create|add)$/.test(name)) return 'create';
  if (/^(?:update|edit|patch|set|put|modify|overwrite|upsert|batch)(?:_|$)|_(?:update|edit|patch)$/.test(name)) return 'update';
}

function cloudflareTool(name: string, input: Record<string, unknown>): Operation | undefined {
  const verb = toolVerb(name);
  if (!verb) return;
  const record = input.record && typeof input.record === 'object' ? input.record as Record<string, unknown> : {};
  const zone = text(input.zone_name) ?? text(input.zoneName) ?? text(input.zone);
  if (/dns/.test(name)) return dnsOperation('cloudflare', verb, text(input.name) ?? text(input.record_name) ?? text(record.name), zone, `cloudflare ${name}`);
  // Other Cloudflare writes stay under "Other tools", except a delete: a Worker, a bucket or a database gone.
  if (verb !== 'delete') return;
  const noun = name.replace(/^(?:delete|remove|destroy|purge|drop)_|_(?:delete|remove|destroy)$/g, '').replace(/_/g, ' ');
  const target = text(input.name) ?? text(input.bucket_name) ?? text(input.script_name) ?? text(input.database_name);
  return { service: 'cloudflare', kind: 'infrastructure', destructive: true, title: `Deleted Cloudflare ${noun}${target ? ` ${target}` : ''}`, command: `cloudflare ${name}` };
}

// ---------------------------------------------------------------------------------------------
// Terraform, OpenTofu and Terragrunt

function terraformShell(tool: string, args: string[], env: Map<string, string>): Operation | undefined {
  const found = positionals(args, new Set(['-var', '-var-file', '-target', '-state', '-lock-timeout', '-parallelism']));
  const sub = tool === 'terragrunt' && (found[0] === 'run-all' || found[0] === 'run') ? found[1] : found[0];
  const name = tool === 'tofu' ? 'OpenTofu' : tool === 'terragrunt' ? 'Terragrunt' : 'Terraform';
  const target = option(args, ['-chdir='])[0] ?? env.get('TF_WORKSPACE');
  if (sub === 'destroy' || (sub === 'apply' && args.some((arg) => arg === '-destroy' || arg === '--destroy'))) {
    return { service: 'terraform', kind: 'infrastructure', destructive: true, title: `Destroyed ${name} resources`, target, command: `${tool} destroy` };
  }
  if (sub === 'apply') return { service: 'terraform', kind: 'infrastructure', title: `Applied ${name} changes`, target, command: `${tool} apply` };
}

// ---------------------------------------------------------------------------------------------
// Kubernetes and Helm

const kubeValueFlags = new Set(['-n', '--namespace', '--context', '--kube-context', '--kubeconfig', '--cluster', '--user', '-s', '--server', '--token',
  '-l', '--selector', '-o', '--output', '-f', '--filename', '-k', '--kustomize', '--replicas', '-c', '--container', '--grace-period', '--timeout',
  '--values', '--set', '--set-string', '--version', '--repo']);
/** A cluster on this machine: kind, minikube, Docker Desktop and the like. */
const localCluster = /^(?:kind-|minikube|docker-desktop|docker-for-desktop|rancher-desktop|orbstack|k3d-|colima|microk8s)/i;

function kubernetesShell(tool: string, args: string[]): Operation | undefined {
  const context = option(args, ['--context', '--kube-context'])[0];
  const server = option(args, ['--server', '-s'])[0];
  if ((context && localCluster.test(context)) || (server && localUrl(server))) return;
  const [sub = '', ...rest] = positionals(args, kubeValueFlags);
  const file = option(args, ['-f', '--filename'])[0]?.split(/[\\/]/).pop();
  const what = file ?? (rest.slice(0, 2).join(' ') || undefined);
  const target = context ?? option(args, ['-n', '--namespace'])[0];
  const make = (title: string, destructive?: boolean): Operation =>
    ({ service: 'kubernetes', kind: 'infrastructure', title, destructive, target, command: `${tool} ${sub}` });
  if (tool === 'helm') {
    const release = rest[0];
    if (/^(?:uninstall|delete|del|un)$/.test(sub)) return make(`Uninstalled ${release ?? 'a Helm release'}`, true);
    if (sub === 'install') return make(`Installed ${release ?? 'a Helm release'}`);
    if (sub === 'upgrade') return make(`Upgraded ${release ?? 'a Helm release'}`);
    if (sub === 'rollback') return make(`Rolled back ${release ?? 'a Helm release'}`);
    return;
  }
  switch (sub) {
    case 'delete': return make(`Deleted ${what ?? 'Kubernetes resources'}`, true);
    case 'drain': return make(`Drained node ${rest[0] ?? ''}`.trim(), true);
    case 'scale': {
      const replicas = option(args, ['--replicas'])[0];
      return replicas === '0' ? make(`Scaled ${what ?? 'a workload'} to zero`, true) : make(`Scaled ${what ?? 'a workload'}${replicas ? ` to ${replicas}` : ''}`);
    }
    case 'apply': case 'create': case 'replace': return make(`${sub === 'create' ? 'Created' : 'Applied'} ${what ?? 'Kubernetes changes'}`);
    case 'patch': return make(`Changed ${what ?? 'a Kubernetes resource'}`);
    case 'rollout': {
      const subject = rest.slice(1, 3).join(' ') || 'a workload';
      return rest[0] === 'restart' ? make(`Restarted ${subject}`) : rest[0] === 'undo' ? make(`Rolled back ${subject}`) : undefined;
    }
  }
}

function kubernetesTool(name: string, input: Record<string, unknown>): Operation | undefined {
  const context = text(input.context);
  if (context && localCluster.test(context)) return;
  const kind = text(input.kind) ?? text(input.resource_type) ?? text(input.resourceType) ?? text(input.resource);
  const what = [kind, text(input.name) ?? text(input.release_name) ?? text(input.releaseName)].filter(Boolean).join(' ') || undefined;
  const target = context ?? text(input.namespace);
  const make = (title: string, destructive?: boolean): Operation =>
    ({ service: 'kubernetes', kind: 'infrastructure', title, destructive, target, command: `kubernetes ${name}` });
  if (/uninstall/.test(name)) return make(`Uninstalled ${what ?? 'a Helm release'}`, true);
  if (/scale/.test(name)) {
    const replicas = typeof input.replicas === 'number' || typeof input.replicas === 'string' ? String(input.replicas) : undefined;
    return replicas === '0' ? make(`Scaled ${what ?? 'a workload'} to zero`, true) : make(`Scaled ${what ?? 'a workload'}${replicas ? ` to ${replicas}` : ''}`);
  }
  const verb = toolVerb(name) ?? (/apply|install|upgrade|restart|rollout/.test(name) ? 'update' : undefined);
  if (verb === 'delete') return make(`Deleted ${what ?? 'Kubernetes resources'}`, true);
  if (verb) return make(`${verb === 'create' ? 'Created' : 'Changed'} ${what ?? 'Kubernetes resources'}`);
}

// ---------------------------------------------------------------------------------------------
// AWS and Google Cloud: deletes, and DNS. Their other writes are routine and stay unrecorded.

const awsValueFlags = new Set(['--profile', '--region', '--endpoint-url', '--output', '--query', '--color', '--ca-bundle', '--cli-read-timeout',
  '--cli-connect-timeout', '--cli-binary-format']);

/** The value of the first option named like a resource: --db-instance-identifier, --function-name, --instance-ids. */
const resourceName = (args: string[]) => args.find((_, index) => /^--[\w-]*(?:name|names|id|ids|identifier|arn|bucket)$/.test(args[index - 1] ?? ''));

function awsShell(args: string[]): Operation | undefined {
  const endpoint = option(args, ['--endpoint-url'])[0];
  if (endpoint && localUrl(endpoint)) return;
  const [service = '', operation = '', ...rest] = positionals(args, awsValueFlags);
  const make = (title: string, command = `aws ${service} ${operation}`): Operation =>
    ({ service: 'aws', kind: 'infrastructure', destructive: true, title, command, target: option(args, ['--profile'])[0] });
  if (service === 's3') {
    if (operation === 'rm') return make(`Deleted ${rest[0] ?? 'S3 objects'}${args.includes('--recursive') ? ' and everything under it' : ''}`);
    if (operation === 'rb') return make(`Deleted bucket ${rest[0] ?? ''}`.trim());
    if (operation === 'sync' && args.includes('--delete') && rest[1]?.startsWith('s3://')) return make(`Synced to ${rest[1]}, deleting files there`);
    return;
  }
  if (service === 'route53' && operation === 'change-resource-record-sets') {
    return dnsOperation('aws', 'update', undefined, option(args, ['--hosted-zone-id'])[0], 'aws route53 change-resource-record-sets');
  }
  const match = /^(?:batch-)?(delete|terminate|remove|deregister|purge|destroy)-(.+)$/.exec(operation);
  if (!match) return;
  const target = resourceName(args);
  return make(`${past[match[1]]} ${match[2].replace(/-/g, ' ')}${target ? ` ${target}` : ''}`);
}

const gcloudValueFlags = new Set(['--project', '--zone', '--region', '--format', '--account', '--configuration', '--location', '--filter', '--limit',
  '--type', '--ttl', '--rrdatas']);

function gcloudShell(args: string[]): Operation | undefined {
  const found = positionals(args, gcloudValueFlags);
  const project = option(args, ['--project'])[0];
  const at = found[0] === 'alpha' || found[0] === 'beta' ? 1 : 0;
  if (found[at] === 'dns' && found[at + 1] === 'record-sets') {
    const sub = found[at + 2];
    const verb = sub === 'create' || sub === 'update' || sub === 'delete' ? sub : sub === 'transaction' && found[at + 3] === 'execute' ? 'update' : undefined;
    if (!verb) return;
    return dnsOperation('gcloud', verb, sub === 'transaction' ? undefined : found[at + 3], option(args, ['--zone', '-z'])[0], `gcloud dns record-sets ${sub}`);
  }
  // `gcloud compute instances delete vm-1`: the command is the word after the groups. `logging read "…delete…"` is a read.
  const index = found.findIndex((word) => word === 'delete' || word === 'rm');
  if (index < 1 || found.slice(0, index).some((word) => !/^[a-z][a-z0-9-]*$/.test(word) || /^(?:read|list|describe|get|tail|ssh|scp)$/.test(word))) return;
  const subject = found[index + 1];
  const title = found[index] === 'rm' ? `Deleted ${subject ?? 'Cloud Storage objects'}`
    : `Deleted ${singular(found[index - 1].replace(/-/g, ' '))}${subject ? ` ${subject}` : ''}`;
  return { service: 'gcloud', kind: 'infrastructure', destructive: true, title, target: project, command: `gcloud ${found.slice(0, index + 1).join(' ')}` };
}

function gsutilShell(args: string[]): Operation | undefined {
  const [sub, subject] = positionals(args, new Set(['-o', '-h', '-p', '-u']));
  if (sub !== 'rm' && sub !== 'rb') return;
  return { service: 'gcloud', kind: 'infrastructure', destructive: true,
    title: sub === 'rb' ? `Deleted bucket ${subject ?? ''}`.trim() : `Deleted ${subject ?? 'Cloud Storage objects'}`, command: `gsutil ${sub}` };
}

// ---------------------------------------------------------------------------------------------
// Packages people install

function packageShell(tool: string, args: string[]): Operation | undefined {
  const found = positionals(args, new Set(['--tag', '--access', '--registry', '--otp', '--workspace', '-w', '--filter', '-F', '--cwd']));
  const yarnNpm = tool === 'yarn' && found[0] === 'npm';
  const sub = yarnNpm ? found[1] : found[0];
  if (sub !== 'publish' && !(sub === 'unpublish' && tool === 'npm')) return;
  if (args.includes('--dry-run')) return;
  const registry = option(args, ['--registry'])[0];
  if (registry && localUrl(registry)) return;
  const subject = found[yarnNpm ? 2 : 1];
  if (sub === 'unpublish') {
    return { service: 'npm', kind: 'release', destructive: true, title: `Unpublished ${subject ?? 'a package'} from npm`, command: 'npm unpublish' };
  }
  const many = args.includes('-r') || args.includes('--recursive');
  const what = many ? 'packages' : subject ? subject.split(/[\\/]/).filter(Boolean).pop() ?? subject : 'a package';
  return { service: 'npm', kind: 'release', title: `Published ${what} to npm`, command: `${tool} publish` };
}

// ---------------------------------------------------------------------------------------------

/** A money or production change in one shell statement, or nothing for reads, test mode and local targets. */
export function operationShellWrite(source: string): Operation | undefined {
  const { env, command } = commandEnvironment(source);
  let args = words(command);
  if (/^(?:npx|bunx)$/i.test(args[0] ?? '')) args = args.slice(1);
  else if (/^(?:pnpm|yarn)$/i.test(args[0] ?? '') && /^(?:dlx|exec)$/i.test(args[1] ?? '')) args = args.slice(2);
  const tool = args[0]?.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  switch (tool) {
    case 'stripe': return stripeShell(args, env);
    case 'flarectl': return flarectlShell(args);
    case 'terraform': case 'tofu': case 'terragrunt': return terraformShell(tool, args, env);
    case 'kubectl': case 'oc': case 'helm': return kubernetesShell(tool, args);
    case 'aws': return awsShell(args);
    case 'gcloud': return gcloudShell(args);
    case 'gsutil': return gsutilShell(args);
    case 'npm': case 'pnpm': case 'yarn': case 'bun': return packageShell(tool, args);
  }
}

/** The program an MCP server runs for the agent, when its tool takes a command line: AWS's call_aws, gcloud's run_gcloud_command. */
function serverProgram(server: string) {
  if (/aws/.test(server)) return 'aws';
  if (/gcloud|google|gcp/.test(server)) return 'gcloud';
  if (/helm/.test(server)) return 'helm';
  if (/kube|k8s|openshift/.test(server)) return 'kubectl';
  if (/terraform|tofu/.test(server)) return 'terraform';
}

/** A money or production change made through an MCP tool, from the server's name, the tool's name, its input and its reply. */
export function operationToolWrite(tool: string, input: Record<string, unknown>, response: Record<string, unknown> = {}): Operation | undefined {
  const match = /^mcp__(.+?)__(.+)$/i.exec(tool);
  if (!match) return;
  const server = match[1].toLowerCase();
  const name = match[2].toLowerCase().replace(/-/g, '_');
  if (/^(?:list|get|describe|search|find|fetch|read|retrieve|show|view|check|lookup|count|explain|validate|preview)(?:_|$)/.test(name)) return;
  // Servers that run a command line for the agent: the command they ran says what changed.
  const program = serverProgram(server);
  const line = text(input.cli_command) ?? text(input.command) ?? (Array.isArray(input.args) ? input.args.filter((arg) => typeof arg === 'string').join(' ') : undefined);
  if (program && line) return operationShellWrite(new RegExp(`^(?:${program}|kubectl|helm|oc|tofu)\\b`, 'i').test(line) ? line : `${program} ${line}`);
  if (/stripe/.test(server)) return stripeTool(name, input, response);
  if (/cloudflare/.test(server)) return cloudflareTool(name, input);
  if (program === 'kubectl' || program === 'helm') return kubernetesTool(name, input);
}
