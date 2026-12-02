import { describe, expect, it } from 'vitest';
import {
  actionCaptureRule, captureMode, classify, defaultSettings, operationShellWrite, operationToolWrite, shellWrites, type Capture,
} from './index';

const shell = (command: string) => operationShellWrite(command);
const tool = (name: string, input: Record<string, unknown> = {}, response: Record<string, unknown> = {}) => operationToolWrite(`mcp__${name}`, input, response);

describe('money and production changes', () => {
  it('records live Stripe changes and never test mode', () => {
    expect(shell('stripe refunds create --charge=ch_1 --live')).toMatchObject({ service: 'stripe', kind: 'payment', title: 'Refunded a payment', destructive: true });
    expect(shell('stripe subscriptions cancel sub_1 --live')).toMatchObject({ title: 'Canceled a subscription', target: 'sub_1', destructive: true });
    expect(shell('STRIPE_API_KEY=sk_live_abc stripe customers create --email=a@acme.example')).toMatchObject({ title: 'Created a Stripe customer' });
    expect(shell('stripe post /v1/refunds -d charge=ch_1 --live')).toMatchObject({ title: 'Refunded a payment' });
    expect(shell('stripe post /v1/subscriptions/sub_1/cancel --live')).toMatchObject({ title: 'Canceled a subscription', target: 'sub_1' });
    // Test mode moves no money; reads change nothing.
    expect(shell('stripe refunds create --charge=ch_1')).toBeUndefined();
    expect(shell('stripe customers list --live')).toBeUndefined();
    expect(tool('stripe__create_refund', { payment_intent: 'pi_1' }, { livemode: true })).toMatchObject({ title: 'Refunded a payment', target: 'pi_1' });
    expect(tool('claude_ai_Stripe__cancel_subscription', { subscription: 'sub_1' })).toMatchObject({ title: 'Canceled a subscription' });
    expect(tool('stripe__create_refund', {}, { livemode: false })).toBeUndefined();
    expect(tool('stripe__list_customers')).toBeUndefined();
  });

  it('records DNS changes wherever they are hosted', () => {
    expect(tool('cloudflare__update_dns_record', { name: 'api.acme.example', zone_name: 'acme.example' }))
      .toMatchObject({ service: 'cloudflare', kind: 'dns', title: 'Changed DNS record api.acme.example', target: 'acme.example' });
    expect(tool('cloudflare__delete_dns_record', { name: 'old.acme.example' })).toMatchObject({ title: 'Deleted DNS record old.acme.example', destructive: true });
    expect(shell('flarectl dns create --zone acme.example --name www --type CNAME --content acme.example')).toMatchObject({ title: 'Added DNS record www' });
    expect(shell('aws route53 change-resource-record-sets --hosted-zone-id Z1 --change-batch file://change.json')).toMatchObject({ service: 'aws', kind: 'dns', target: 'Z1' });
    expect(shell('gcloud dns record-sets delete api.acme.example. --type=A --zone=acme')).toMatchObject({ service: 'gcloud', kind: 'dns', destructive: true });
    // A Cloudflare write that isn't DNS or a delete stays under "Other tools".
    expect(tool('cloudflare__workers_deploy')).toBeUndefined();
    expect(tool('cloudflare__delete_r2_bucket', { name: 'uploads' })).toMatchObject({ kind: 'infrastructure', title: 'Deleted Cloudflare r2 bucket uploads', destructive: true });
  });

  it('records infrastructure changes, and what deletes it as destructive', () => {
    expect(shell('terraform -chdir=infra/prod apply -auto-approve')).toMatchObject({ service: 'terraform', title: 'Applied Terraform changes', target: 'infra/prod' });
    expect(shell('terraform destroy -auto-approve')).toMatchObject({ title: 'Destroyed Terraform resources', destructive: true });
    expect(shell('tofu apply -destroy')).toMatchObject({ title: 'Destroyed OpenTofu resources', destructive: true });
    expect(shell('terraform plan')).toBeUndefined();
    expect(shell('kubectl --context prod delete deployment web -n shop')).toMatchObject({ service: 'kubernetes', title: 'Deleted deployment web', target: 'prod', destructive: true });
    expect(shell('kubectl scale deployment/web --replicas=0')).toMatchObject({ title: 'Scaled deployment/web to zero', destructive: true });
    expect(shell('kubectl apply -f k8s/web.yaml')).toMatchObject({ title: 'Applied web.yaml' });
    expect(shell('helm uninstall checkout --kube-context prod')).toMatchObject({ title: 'Uninstalled checkout', destructive: true });
    expect(shell('kubectl get pods')).toBeUndefined();
    expect(shell('aws s3 rm s3://acme-uploads/2026 --recursive --profile prod')).toMatchObject({ service: 'aws', title: 'Deleted s3://acme-uploads/2026 and everything under it', target: 'prod' });
    expect(shell('aws ec2 terminate-instances --instance-ids i-123')).toMatchObject({ title: 'Terminated instances i-123', destructive: true });
    expect(shell('aws rds delete-db-instance --db-instance-identifier orders')).toMatchObject({ title: 'Deleted db instance orders' });
    expect(shell('aws s3 cp build s3://acme-site --recursive')).toBeUndefined();
    expect(shell('aws ec2 describe-instances')).toBeUndefined();
    expect(shell('gcloud compute instances delete vm-1 --zone us-east1-b --project acme')).toMatchObject({ service: 'gcloud', title: 'Deleted instance vm-1', target: 'acme' });
    expect(shell('gcloud storage rm gs://acme-uploads/old')).toMatchObject({ title: 'Deleted gs://acme-uploads/old' });
    expect(shell('gcloud logging read "protoPayload.methodName=delete"')).toBeUndefined();
    expect(shell('gcloud compute ssh vm-1 -- rm -rf /tmp/cache')).toBeUndefined();
    expect(tool('aws_api__call_aws', { cli_command: 'aws dynamodb delete-table --table-name orders' })).toMatchObject({ title: 'Deleted table orders' });
    expect(tool('gcloud__run_gcloud_command', { args: ['projects', 'delete', 'acme-old'] })).toMatchObject({ title: 'Deleted project acme-old' });
    expect(tool('kubernetes__resources_delete', { kind: 'Deployment', name: 'web', context: 'prod' })).toMatchObject({ title: 'Deleted Deployment web', destructive: true });
  });

  it('never records a cluster, endpoint or registry on this machine', () => {
    expect(shell('kubectl --context kind-dev delete pod web-1')).toBeUndefined();
    expect(shell('kubectl --server https://127.0.0.1:6443 delete pod web-1')).toBeUndefined();
    expect(shell('aws --endpoint-url http://localhost:4566 s3 rb s3://test')).toBeUndefined();
    expect(shell('npm publish --registry http://localhost:4873')).toBeUndefined();
    expect(tool('kubernetes__resources_delete', { name: 'web', context: 'minikube' })).toBeUndefined();
  });

  it('records published packages, not dry runs', () => {
    expect(shell('npm publish --access public')).toMatchObject({ service: 'npm', kind: 'release', title: 'Published a package to npm' });
    expect(shell('pnpm -r publish')).toMatchObject({ title: 'Published packages to npm' });
    expect(shell('pnpm --filter @acme/cli publish')).toMatchObject({ title: 'Published a package to npm' });
    expect(shell('npm unpublish @acme/cli@1.0.1')).toMatchObject({ title: 'Unpublished @acme/cli@1.0.1 from npm', destructive: true });
    expect(shell('npm publish --dry-run')).toBeUndefined();
    expect(shell('npm run publish')).toBeUndefined();
  });

  it('names them in the inbox and puts the risky ones in Needs attention', () => {
    const capture = (refs: Capture['refs'], result: 'ok' | 'error' = 'ok'): Capture => ({ id: 'a', sessionId: 's', kind: 'tool', at: 1, tool: 'Bash', command: 'terraform destroy', result, refs });
    const destroyed = classify(capture({ service: 'terraform', operation: 'infrastructure', destructive: true, change: 'Destroyed Terraform resources', target: 'infra/prod' }))!;
    expect(destroyed).toMatchObject({ app: 'operations', type: 'infra_destructive', title: 'Destroyed Terraform resources', destination: 'infra/prod' });
    expect(classify(capture({ service: 'stripe', operation: 'payment', destructive: true, change: 'Refunded a payment' }, 'error'))).toMatchObject({ title: 'Tried to refund a payment', destination: 'Stripe' });
    const mode = (app: 'operations', type: string) => captureMode(defaultSettings, actionCaptureRule({ app, type, title: '', destination: '' }));
    expect(['payment', 'dns_change', 'infra_destructive', 'release'].map((type) => mode('operations', type))).toEqual(['attention', 'attention', 'attention', 'attention']);
    expect(mode('operations', 'infra_change')).toBe('record');
    // A shell command is found among the others it runs with.
    expect(shellWrites('cd infra && terraform destroy -auto-approve', 'Bash')).toMatchObject([{ app: 'operations', type: 'infra_destructive', command: 'terraform destroy' }]);
  });

  it('tells Vercel production deployments from previews', () => {
    expect(shellWrites('vercel --prod', 'Bash')).toMatchObject([{ app: 'vercel', type: 'production_deploy', title: 'Deployed to production', command: 'vercel deploy --prod' }]);
    expect(shellWrites('npx vercel deploy --target production', 'Bash')).toMatchObject([{ type: 'production_deploy' }]);
    expect(shellWrites('vercel promote dpl_1', 'Bash')).toMatchObject([{ type: 'production_deploy' }]);
    expect(shellWrites('vercel deploy', 'Bash')).toMatchObject([{ type: 'deploy', title: 'Started a preview deployment' }]);
    const deploy = (command: string, refs: Capture['refs'] = {}, name = 'Bash') =>
      classify({ id: 'a', sessionId: 's', kind: 'tool', at: 1, tool: name, command, result: 'ok', refs });
    expect(deploy('vercel deploy --prod')).toMatchObject({ app: 'vercel', type: 'production_deploy', title: 'Deployed to production' });
    expect(deploy('', { environment: 'production' }, 'mcp__vercel__deploy_to_vercel')).toMatchObject({ type: 'production_deploy' });
    expect(deploy('', {}, 'mcp__vercel__deploy_to_vercel')).toMatchObject({ type: 'deploy' });
    const rule = (type: string) => actionCaptureRule({ app: 'vercel', type, title: '', destination: '' });
    expect([rule('production_deploy'), rule('deploy')]).toEqual(['vercel_production', 'vercel_deploy']);
    expect(captureMode(defaultSettings, 'vercel_production')).toBe('attention');
    expect(captureMode(defaultSettings, 'vercel_deploy')).toBe('record');
  });
});
