// Reading one shell command's words and options, as the shell would split them. Shared by the rules that recognize
// database changes (database.ts) and money and production changes (operations.ts).

/** The command's words, with quotes removed: `psql -c "drop table x"` gives psql, -c, drop table x. */
export function commandWords(source: string): string[] {
  return (source.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? []).map((arg) =>
    /^'.*'$/s.test(arg) ? arg.slice(1, -1).replaceAll("''", "'") : /^".*"$/s.test(arg) ? arg.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : arg);
}

/** Every value given to one of `names`: `-h db`, `-hdb`, `--host db` or `--host=db`. */
export function commandOption(args: string[], names: string[]) {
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

/** Variables set before the command (`DATABASE_URL=… psql`), and the command without them. */
export function commandEnvironment(source: string) {
  const env = new Map([...source.matchAll(/(?:^|\s)([A-Z_][A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)(?=\s)/g)]
    .map(([, key, value]): [string, string] => [key, value.replace(/^(["'])(.*)\1$/, '$2')]));
  const command = source.replace(/^(?:\s*[A-Z_][A-Z0-9_]*=("[^"]*"|'[^']*'|\S+)\s+)+/, '').trim();
  return { env, command };
}
