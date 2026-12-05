import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/engine/DataHub.ts", import.meta.url), "utf8");
const parsed = ts.createSourceFile("DataHub.ts", source, ts.ScriptTarget.Latest, true);
const node = parsed.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === "startHub");
assert.ok(node);
const compiled = ts.transpileModule(node.getText(parsed).replace(/^export /, ""), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const makeStart = new Function("window", "document", "getCurrentWindow", "isExtraDock", "ipc", "subscribe", "state", "setHub", "bus", "acceptProvider", `${compiled}\nreturn startHub;`);

function harness(label, kind = "dock") {
  const extra = label.startsWith("dock-");
  const handlers = new Map();
  const root = { dataset: {} };
  const state = { fullscreen: false };
  let visibilityWrites = 0;
  const start = makeStart(
    { location: { search: `?window=${kind}${extra ? "&extra=1" : ""}` } },
    { documentElement: root },
    () => ({ label }),
    extra,
    {
      getSettings: async () => ({ position: "bottom" }),
      getProviders: async () => [],
      mediaState: async () => ({}),
    },
    (event, handler) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    state,
    (patch) => {
      if ("fullscreen" in patch) visibilityWrites++;
      Object.assign(state, patch);
    },
    { emit() {} },
    () => {},
  );
  const stop = start();
  return {
    label, state, root, stop,
    emit: (event, payload) => handlers.get(event)?.(payload),
    get visibilityWrites() { return visibilityWrites; },
    get listenerCount() { return handlers.size; },
  };
}

const main = harness("dock");
const secondary = harness("dock-1");
const third = harness("dock-2");
const toast = harness("toast", "toast");
const settings = harness("settings", "settings");
const windows = [main, secondary, third, toast, settings];
const emit = (event, payload) => windows.forEach((window) => window.emit(event, payload));
const auto = (label, hidden) => label === "dock"
  ? emit("dock:autohide", hidden)
  : emit("dock:autohide-extra", { label, hidden });
const expectHidden = (expected) => windows.forEach((window, index) => {
  assert.equal(window.state.fullscreen, expected[index], window.label);
  assert.equal(window.root.dataset.hidden === "true", expected[index], `${window.label} animation state`);
});

try {
  emit("dock:autohide", true);
  expectHidden([true, false, false, false, false]);
  emit("dock:autohide", false);
  expectHidden([false, false, false, false, false]);
  emit("dock:autohide-extra", { label: "dock", hidden: true });
  expectHidden([false, false, false, false, false]);

  auto("dock-1", true);
  expectHidden([false, true, false, false, false]);
  auto("dock", true);
  auto("dock-2", true);
  expectHidden([true, true, true, false, false]);

  auto("dock-1", false);
  expectHidden([true, false, true, false, false]);
  auto("dock-1", true);
  auto("dock", false);
  expectHidden([false, true, true, false, false]);

  const writes = windows.map((window) => window.visibilityWrites);
  auto("dock", false);
  auto("dock-1", true);
  auto("dock-2", true);
  assert.deepEqual(windows.map((window) => window.visibilityWrites), writes, "state re-broadcasts do not rerender unchanged docks");
  auto("dock-removed", true);
  assert.deepEqual(windows.map((window) => window.visibilityWrites), writes, "unknown dock labels are ignored");

  emit("dock:fullscreen", true);
  auto("dock", false);
  auto("dock-1", false);
  expectHidden([true, false, true, true, true]);
  emit("dock:fullscreen", false);
  expectHidden([false, false, true, false, false]);

  auto("dock", true);
  emit("dock:fullscreen", true);
  emit("dock:fullscreen", false);
  expectHidden([true, false, true, false, false]);

  for (const window of windows) auto(window.label, false);
  expectHidden([false, false, false, false, false]);

  const reloaded = harness("dock-1");
  reloaded.emit("dock:autohide-extra", { label: "dock-1", hidden: true });
  assert.equal(reloaded.state.fullscreen, true, "a reloaded webview accepts its re-broadcast state");
  reloaded.stop();
  assert.equal(reloaded.listenerCount, 0);
} finally {
  windows.forEach((window) => window.stop());
}
for (const window of windows) assert.equal(window.listenerCount, 0, `${window.label} cleans up its listeners`);
console.log("dock auto-hide: per-window routing, independent reveal, fullscreen, re-broadcast and cleanup ok");
