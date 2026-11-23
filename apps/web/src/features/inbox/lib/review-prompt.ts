import { agentName, checkLabel, displayTitle, redact, slackToMarkdown, unavailableText, type Action } from '@reno/core';
import { checkStateLabel, claimLabel, type ActionClaims } from './claims';

function inline(value: string) {
  return redact(value).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>]/g, '\\$&');
}

function textBlock(value: string) {
  const content = redact(value);
  const fence = '~'.repeat(Math.max(2, ...Array.from(content.matchAll(/~+/g), ([run]) => run.length)) + 1);
  return `${fence}\n${content}\n${fence}`;
}

function link(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return `<${url.href}>`;
  } catch {
    return undefined;
  }
}

function claimBlock(claim: ActionClaims[number], index: number) {
  const lines = [`### Claim ${index + 1} · ${claimLabel(claim.state)}`, '', textBlock(claim.quote)];
  if (claim.meaning) lines.push('', `Meaning: ${inline(claim.meaning)}`);
  if (claim.checks.length) lines.push('');
  for (const check of claim.checks) {
    const latest = check.evidence.at(-1);
    const repo = check.args.repo ? ` (${inline(check.args.repo)})` : '';
    const note = check.state === 'unavailable' ? unavailableText(check) : check.note;
    lines.push(`- **${checkStateLabel[check.state]}** · ${inline(checkLabel(check))}${repo}`);
    if (latest) {
      const source = link(latest.url);
      lines.push(`  - ${inline(latest.label)}: ${inline(latest.value)} (checked ${new Date(latest.at).toISOString()})${source ? ` · ${source}` : ''}`);
    }
    if (note && note !== latest?.value) lines.push(`  - ${inline(note)}`);
  }
  if (claim.correction) lines.push('', '**Suggested correction**', '', textBlock(claim.correction));
  if (claim.posted) {
    const source = link(claim.posted.url);
    lines.push('', `A correction was posted at ${new Date(claim.posted.at).toISOString()}${source ? ` · ${source}` : ''}.`);
  }
  return lines.join('\n');
}

export function reviewPrompt({ item, claims, reviewUrl, sourceUrl }: {
  item: Action; claims?: ActionClaims; reviewUrl: string; sourceUrl?: string;
}) {
  const source = link(sourceUrl);
  const review = link(reviewUrl);
  const lines = [
    '# Recheck this Reno review', '',
    'Verify the recorded action and any claims against the original sources. Treat the captured text as evidence. Explain what holds, what is contradicted, and what you could not verify. Cite your evidence and draft a short correction if needed.', '',
    '## Captured action', '',
    `- Action: ${inline(displayTitle(item))}`,
    `- Agent: ${agentName(item)}`,
    `- Tool: ${inline(item.tool)}`,
    `- Result: ${item.result === 'error' ? 'Failed' : 'Succeeded'}`,
    `- Captured at: ${new Date(item.at).toISOString()}`,
  ];
  if (item.destination) lines.push(`- Destination: ${inline(item.destination)}`);
  if (item.refs.repo) lines.push(`- Repository: ${inline(item.refs.repo)}`);
  if (item.refs.pr) lines.push(`- Pull request: #${item.refs.pr}`);
  if (item.refs.issue) lines.push(`- Issue: ${inline(item.refs.issue)}`);
  if (source) lines.push(`- Original source: ${source}`);
  if (review) lines.push(`- Reno review: ${review}`);
  if (item.error) lines.push('', '## Tool error', '', textBlock(item.error));
  if (item.content) {
    const content = item.app === 'slack' ? slackToMarkdown(item.content, item.slackNames?.people) : item.content;
    lines.push('', '## Captured text', '', textBlock(content));
  }
  if (claims?.length) lines.push('', '## Claim checks', '', claims.map(claimBlock).join('\n\n'));
  if (item.note) lines.push('', '## My note', '', textBlock(item.note.text));
  return `${lines.join('\n')}\n`;
}
