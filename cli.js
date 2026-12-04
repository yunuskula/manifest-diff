import { compare } from './src/compare.js';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log('Usage: node cli.js SOURCE.jsonl REPLICA.jsonl NEW-REPORT.jsonl');
} else if (args.length !== 3) {
  console.error('Usage: node cli.js SOURCE.jsonl REPLICA.jsonl NEW-REPORT.jsonl');
  process.exitCode = 2;
} else {
  try {
    const [source, replica, output] = args;
    const summary = await compare({ source, replica, output });
    console.log(JSON.stringify(summary));
    const { missing, extra, changed } = summary.counts;
    process.exitCode = missing + extra + changed > 0 ? 3 : 0;
  } catch (error) {
    console.error(
      error.code === 'EEXIST' ? 'Output exists; choose a new report path.' : error.message,
    );
    process.exitCode = 2;
  }
}
