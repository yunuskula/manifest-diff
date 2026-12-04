import { compare } from '../../src/compare.js';
const [source, replica, output, stage] = process.argv.slice(2);
await compare({ source, replica, output }, async (phase) => {
  if (phase === stage) {
    process.on('message', () => {});
    process.send({ phase });
    await new Promise(() => {});
  }
});
