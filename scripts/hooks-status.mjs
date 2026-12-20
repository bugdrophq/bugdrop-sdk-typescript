import { inventory } from './hooks/status.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--all')) {
  throw new Error('Usage: npm run hooks:status [-- --all]');
}
const trees = inventory(process.cwd(), args.includes('--all'));
if (!trees.length) throw new Error('Current checkout is not registered');
for (const tree of trees) {
  const label = tree.branch ?? tree.skip ?? 'unknown';
  const path = tree.scope ? `${tree.scope} ${JSON.stringify(tree.path)}` : 'unavailable';
  console.log(
    `${tree.state}  ${label} ${tree.head?.slice(0, 8) ?? '-'}  ${JSON.stringify(tree.root)}`
  );
  console.log(`  ${path} — ${tree.reason}`);
}
