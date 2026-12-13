const { domainQueryGrants } = require('../dist/src/hagen/hagen-select');

const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const role = 'dockstation_hagen_reader';
process.stdout.write(`GRANT USAGE ON SCHEMA public TO ${role};\n`);
for (const { table, columns } of domainQueryGrants) {
  process.stdout.write(
    `GRANT SELECT (${columns.map(quote).join(', ')}) ON TABLE public.${quote(table)} TO ${role};\n`,
  );
}
