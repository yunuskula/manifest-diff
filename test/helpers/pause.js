const [source, replica, output, stage, module] = process.argv.slice(2);
const { compare } = await import(module);
await compare({ source, replica, output }, async (phase) => {
  if (phase === stage) {
    process.on('message', () => {});
    process.send({ phase });
    await new Promise(() => {});
  }
});
