const MODEL_SUFFIX = ".machine.json";
const TRACE_SUFFIX = ".trace.json";

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const name = (value) => typeof value === "string" && value.trim() !== "" && value === value.trim();

const readDocument = (file, read, nonRegular) => {
  if (nonRegular.has(file)) return { error: "Use a regular JSON file." };
  try {
    return { value: JSON.parse(read(file)) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { error: "Fix the invalid JSON." };
  }
};

const shapeError = (model) => {
  if (!record(model) || !Array.isArray(model.states) || !Array.isArray(model.transitions)) {
    return "Declare the machine's initial state, states array, and transitions array.";
  }
  const states = new Set(model.states);
  if (!model.states.every(name) || states.size !== model.states.length || !states.has(model.initial)) {
    return "Declare unique named states and use one of them as the initial state.";
  }
  return undefined;
};

const knownTransition = (transition, states) => record(transition) && states.has(transition.from) && name(transition.event) && states.has(transition.to);

const finding = (file, message, doThis) => ({ file, message, doThis });

const parsedModel = (file, input, nonFiles) => {
  const cached = input.cache?.get(file);
  if (cached) return cached;
  const doc = readDocument(file, input.read, nonFiles);
  const model = doc.value;
  let error = doc.error ?? shapeError(model);
  if (!error) {
    const states = new Set(model.states);
    const index = model.transitions.findIndex((t) => !knownTransition(t, states));
    if (index >= 0) error = `Declare a known from state, a named event, and a known to state for transition ${index + 1}.`;
  }
  const result = { model, validity: error };
  input.cache?.set(file, result);
  return result;
};

const deterministicTable = (parsed) => {
  if (parsed.table) return;
  const { model } = parsed;
  parsed.table = new Map(model.states.map((s) => [s, new Map()]));
  for (const t of model.transitions) {
    const events = parsed.table.get(t.from);
    if (events.has(t.event)) parsed.determinism ??= `Give state "${t.from}" one destination for event "${t.event}".`;
    events.set(t.event, t.to);
  }
};

const unreachable = (model) => {
  const edges = new Map(model.states.map((s) => [s, []]));
  for (const t of model.transitions) edges.get(t.from).push(t.to);
  const reached = new Set([model.initial]);
  for (const state of reached) for (const next of edges.get(state)) reached.add(next);
  const unused = model.states.filter((s) => !reached.has(s));
  return unused.length ? `Connect these states to the initial state or remove them: ${unused.join(", ")}.` : undefined;
};

const tableIssue = (parsed, mode) => {
  if (mode === "validity" || parsed.validity) return mode === "validity" ? parsed.validity : undefined;
  if (mode === "reachability") return unreachable(parsed.model);
  deterministicTable(parsed);
  return parsed.determinism;
};

const tables = (mode) => (input) => {
  const nonFiles = new Set(input.nonRegular);
  const models = input.files.filter((file) => file.endsWith(MODEL_SUFFIX));
  if (!models.length) input.notApplicable?.("No machine table in scope.");
  return models.flatMap((file) => {
    const parsed = parsedModel(file, input, nonFiles);
    if (parsed.validity && mode !== "validity") input.incomplete?.(`Cannot check ${mode} until ${file} contains a valid transition table.`);
    const error = tableIssue(parsed, mode);
    return error ? [finding(file, "The state machine table is invalid.", error)] : [];
  });
};

const traceError = (trace, model) => {
  if (!record(trace) || trace.initial !== model.initial || !Array.isArray(trace.steps) || trace.steps.length === 0) {
    return "Record the machine's initial state and at least one observed step with an event and its resulting state.";
  }
  let state = trace.initial;
  for (const [index, step] of trace.steps.entries()) {
    const expected = record(step) ? model.table.get(state).get(step.event) : undefined;
    if (expected === undefined || expected !== step.state) {
      return `Inspect the implementation that produced step ${index + 1} from state "${state}", then record a new trace after correcting the transition.`;
    }
    state = expected;
  }
  return undefined;
};

const traces = (input) => {
  const { files, read, nonRegular = [] } = input;
  const known = new Set(files);
  const nonFiles = new Set(nonRegular);
  if (!files.some((file) => file.endsWith(MODEL_SUFFIX) && known.has(file.slice(0, -MODEL_SUFFIX.length) + TRACE_SUFFIX))) input.notApplicable?.("No machine table has a companion trace in scope.");
  return files.filter((file) => file.endsWith(MODEL_SUFFIX)).flatMap((modelFile) => {
    const file = modelFile.slice(0, -MODEL_SUFFIX.length) + TRACE_SUFFIX;
    if (!known.has(file)) return [];
    const parsed = parsedModel(modelFile, input, nonFiles);
    const error = parsed.validity ?? tableIssue(parsed, "determinism") ?? tableIssue(parsed, "reachability");
    if (error) return [finding(modelFile, "The trace needs a valid state machine table.", error)];
    const model = { initial: parsed.model.initial, table: parsed.table };
    const doc = readDocument(file, read, nonFiles);
    const mismatch = doc.error ?? traceError(doc.value, model);
    return mismatch === undefined ? [] : [finding(file, "The runtime trace does not match the state machine table.", mismatch)];
  });
};

export default { validity: tables("validity"), determinism: tables("determinism"), reachability: tables("reachability"), traces };
