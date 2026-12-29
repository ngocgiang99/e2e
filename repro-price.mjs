// Run in the root of an e2e checkout after `pnpm build`, or in a folder with e2e and @e2e-dev/web installed:
// node repro-price.mjs [--strict-cache]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const checkout = existsSync('packages/e2e');
const e2e = path.resolve(checkout ? 'packages/e2e' : 'node_modules/e2e');
const web = path.resolve(checkout ? 'packages/web' : 'node_modules/@e2e-dev/web');

// Same rows in the same order on both days. Only the two prices trade places.
const PRICES = { 1: { Globex: '$100', Acme: '$500' }, 2: { Globex: '$500', Acme: '$100' } };
let day = 1;
const archived = [];
const server = createServer(async (req, res) => {
  if (req.method === 'POST') {
    let name = '';
    for await (const chunk of req) name += chunk;
    archived.push(`day ${day}: ${name}`);
    return res.end();
  }
  const rows = Object.entries(PRICES[day]).map(
    ([name, price]) => `<tr><td><button data-name="${name}">Archive</button></td><td>${price}</td><td>${name}</td></tr>`,
  );
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>Invoices</title><table>${rows.join('')}</table><div role="status"></div>
<script>for (const el of document.querySelectorAll('button')) el.onclick = async () => {
  await fetch('/', { method: 'POST', body: el.dataset.name });
  document.querySelector('[role=status]').textContent = 'Archived';
};</script>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

const dir = mkdtempSync(path.join(tmpdir(), 'repro-price-'));
mkdirSync(path.join(dir, 'node_modules/@e2e-dev'), { recursive: true });
symlinkSync(e2e, path.join(dir, 'node_modules/e2e'));
symlinkSync(web, path.join(dir, 'node_modules/@e2e-dev/web'));
writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }');
writeFileSync(path.join(dir, 'price.e2e.ts'), `import { expect, test } from 'e2e';
test('archives Acme', async ({ agent, screen }) => {
  await screen.navigate('/');
  await agent.act('Archive Acme');
  await expect(screen.getByRole('status')).toHaveText('Archived');
});
`);
writeFileSync(path.join(dir, 'e2e.config.ts'), `import { web } from '@e2e-dev/web';
// Stands in for the model: presses the last Archive button before the text "Acme".
const executor = {
  name: 'scripted',
  async runStep(ctx) {
    const lines = (await ctx.observe()).text.split('\\n');
    const acme = lines.findIndex((line) => line.includes('"Acme"'));
    const button = lines.slice(0, acme).findLast((line) => line.includes('button "Archive"'));
    await ctx.actions.tap({ id: /#(\\S+)/.exec(button)[1] });
    await ctx.observe();
    return { status: 'passed', summary: 'Archived', verify: [{ role: 'status', check: 'exact', expected: 'Archived' }] };
  },
};
export default {
  tests: '*.e2e.ts',
  targets: [{ engine: web({ app: { url: 'http://127.0.0.1:${server.address().port}' } }) }],
  agents: { default: { executor } },
};
`);
const run = (...flags) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(e2e, 'dist/cli/bin.js'), 'run', '--workers', '1', ...flags], { cwd: dir });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (out += chunk));
  child.on('close', () => resolve(out.split('\n').filter((line) => /^\s+(Tests|Cache) /.test(line)).join('\n') || out));
});
console.log(`day 1, records\n${await run()}`);
const cache = path.join(dir, '.e2e/cache');
const recording = readFileSync(path.join(cache, readdirSync(cache).find((file) => file.endsWith('.replay.yaml'))), 'utf8');
console.log(`recorded target\n${/    target:\n(?:      .*\n)+/.exec(recording)[0].trimEnd()}`);
day = 2;
console.log(`day 2, replays\n${await run(...process.argv.slice(2))}`);
console.log(`what the app archived\n${archived.join('\n')}`);
server.close();
rmSync(dir, { recursive: true });
