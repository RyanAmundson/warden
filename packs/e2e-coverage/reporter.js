export default async function* reporter(events) {
  const results = [];
  for await (const { type, data } of events) {
    if (type === "test:fail") throw new Error(data.name + ": " + data.details.error.message);
    if (type === "test:pass" && data.details.type === "test") {
      results.push({ name: data.name, file: data.file, passed: !data.skip && !data.todo });
    }
  }
  yield JSON.stringify(results);
}
