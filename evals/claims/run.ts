// Reads every case with the configured model and scores what Reno would check. Spends real API calls.
// pnpm eval:claims [--only <id>] [--json]
import { groundStatements, type ClaimCheck, type Statement } from '../../packages/core/claims';
import { extractionRequest, extractStatements } from '../../convex/claims/lib/reader';
import { aiLabel, aiSetup } from '../../convex/model/ai';
import { cases, type EvalCase, type Expected } from './cases';

const plain = (value: string) => value.toLowerCase().replace(/[’‘]/g, '\'').replace(/\s+/g, ' ').trim();
const overlaps = (a: string, b: string) => plain(a).includes(plain(b)) || plain(b).includes(plain(a));

function argsMatch(expected: Expected, check: ClaimCheck) {
  if (expected.name !== check.name) return false;
  return Object.entries(expected.args ?? {}).every(([key, want]) => {
    const got = check.args[key as keyof ClaimCheck['args']];
    if (Array.isArray(want)) return Array.isArray(got) && want.every((item) => got.some((value) => plain(String(value)) === plain(String(item))));
    return got !== undefined && plain(String(got)) === plain(String(want));
  });
}

type Score = { id: string; found: number; expected: number; missed: string[]; wrong: string[]; extra: string[]; statements: Statement[]; error?: string };

function score(item: EvalCase, statements: Statement[]): Score {
  const missed: string[] = [];
  const used = new Set<ClaimCheck>();
  let found = 0;
  let expected = 0;
  for (const claim of item.checked) {
    const candidates = statements.filter(({ quote }) => overlaps(quote, claim.quote)).flatMap(({ checks }) => checks);
    for (const want of claim.checks) {
      expected += 1;
      const hit = candidates.find((check) => !used.has(check) && argsMatch(want, check));
      if (hit) { found += 1; used.add(hit); } else missed.push(`${claim.quote} → ${want.name} ${JSON.stringify(want.args ?? {})}`);
    }
  }
  const wrong = item.unchecked.flatMap((quote) => statements
    .filter((statement) => overlaps(statement.quote, quote))
    .flatMap(({ checks }) => checks.filter((check) => check.state === 'pending').map((check) => `${quote} → ${check.name}`)));
  const extra = statements.flatMap(({ quote, checks }) => checks
    .filter((check) => check.state === 'pending' && !used.has(check) && !wrong.some((line) => line.endsWith(check.name)))
    .map((check) => `${quote} → ${check.name} ${JSON.stringify(check.args)}`));
  return { id: item.id, found, expected, missed, wrong, extra, statements };
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
  const setup = aiSetup('claims');
  if (!setup.ok) {
    console.error(`${setup.problem} The eval reads the same settings as the server.`);
    process.exit(2);
  }
  const model = aiLabel(setup.config);
  const selected = cases.filter((item) => !only || item.id === only);
  const scores: Score[] = [];
  for (const item of selected) {
    try {
      const { statements } = await extractStatements(extractionRequest(item.message), setup.config);
      scores.push(score(item, groundStatements(statements, item.message.context)));
    } catch (error) {
      scores.push({ id: item.id, found: 0, expected: item.checked.reduce((sum, claim) => sum + claim.checks.length, 0), missed: [], wrong: [], extra: [], statements: [],
        error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify({ model, scores }, null, 2));
  } else {
    console.log(`Claims eval with ${model}: ${selected.length} cases\n`);
    for (const result of scores) {
      const mark = result.error ? 'ERROR' : result.wrong.length ? 'FALSE ALARM' : result.missed.length ? 'MISSED' : 'OK';
      console.log(`${mark.padEnd(11)} ${result.id} (${result.found}/${result.expected})${result.error ? `: ${result.error}` : ''}`);
      for (const line of result.wrong) console.log(`    checked, should not: ${line}`);
      for (const line of result.missed) console.log(`    missed: ${line}`);
      for (const line of result.extra) console.log(`    also checked: ${line}`);
    }
    const found = scores.reduce((sum, item) => sum + item.found, 0);
    const expected = scores.reduce((sum, item) => sum + item.expected, 0);
    const wrong = scores.reduce((sum, item) => sum + item.wrong.length, 0);
    console.log(`\nFound ${found} of ${expected} expected checks (${expected ? Math.round(100 * found / expected) : 100}%). Checks that should not run: ${wrong}.`);
  }
  if (scores.some((item) => item.wrong.length || item.error)) process.exit(1);
}

void main();
