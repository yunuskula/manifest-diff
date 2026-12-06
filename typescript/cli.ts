import { compare } from './compare.js';

const usage = 'Usage: node cli.js SOURCE.jsonl REPLICA.jsonl NEW-REPORT.jsonl';
const args = process.argv.slice(2);
const [source, replica, output] = args;
if (args.length === 1 && source === '--help') {
  console.log(usage);
} else if (
  args.length !== 3 || source === undefined || replica === undefined || output === undefined
) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const summary = await compare({ source, replica, output });
    console.log(JSON.stringify(summary));
    const { missing, extra, changed } = summary.counts;
    process.exitCode = missing + extra + changed > 0 ? 3 : 0;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      console.error('Output exists; choose a new report path.');
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 2;
  }
}
