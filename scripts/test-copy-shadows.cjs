// Run with the same Playwright/Chromium and GANDI_BLOCKS_DIR as test-blockinput.cjs:
// node --test scripts/test-copy-shadows.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const webpack = require("webpack");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const repo = path.resolve(__dirname, "..");
const blocks = process.env.GANDI_BLOCKS_DIR || path.dirname(require.resolve("@xigua/gandi-blocks/package.json"));
let browser;
let buildDir;

before(async () => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "gandi-copy-test-"));
  const compiler = webpack({
    context: repo,
    mode: "development",
    devtool: false,
    entry: {
      desktop: "./src/plugins/code-batch-select/useCheeryPick.ts",
      mobile: "./src/plugins/mobile-code-batch-select/useCheeryPick.ts",
      batch: "./src/utils/block-helper.ts",
    },
    resolve: { extensions: [".ts", ".js"], alias: { utils: path.join(repo, "src/utils") } },
    externals: { react: "React" },
    module: { rules: [{ test: /\.ts$/, use: { loader: "ts-loader", options: { transpileOnly: true } } }] },
    output: { path: buildDir, library: ["copyTest", "[name]"] },
  });
  try {
    await new Promise((resolve, reject) => {
      compiler.run((error, stats) => {
        if (error) return reject(error);
        if (stats.hasErrors()) return reject(new Error(stats.toString({ errors: true })));
        resolve();
      });
    });
  } finally {
    await new Promise((resolve) => compiler.close(resolve));
  }
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
});

after(async () => {
  await browser?.close();
  if (buildDir) fs.rmSync(buildDir, { recursive: true, force: true });
});

async function openWorkspace(t, entry) {
  const page = await browser.newPage({ offline: true });
  t.after(() => page.close());
  await page.setContent('<div id="work" style="height:600px;width:900px"></div><div id="plugin"></div>');
  for (const name of ["react", "react-dom"]) {
    await page.addScriptTag({
      path: path.join(path.dirname(require.resolve(name + "/package.json")), "umd", name + ".development.js"),
    });
  }
  await page.addScriptTag({ path: path.join(blocks, "dist/web/vertical.js") });
  await page.addScriptTag({ path: path.join(buildDir, entry + ".js") });
  await page.evaluate(() => {
    // Standalone UMD exposes these host utilities under Blockly.utils.
    Blockly.Utils ??= Blockly.utils;
    window.ws = Blockly.inject("work", { sounds: false });
  });
  return page;
}

for (const platform of ["desktop", "mobile"]) {
  test(platform + " drag records independent IDs for covered nested shadows", async (t) => {
    const page = await openWorkspace(t, platform);
    const start = await page.evaluate((platform) => {
      const originalDrag = Blockly.Gesture.prototype.startDraggingBlock_;
      function Install() {
        copyTest[platform].default({ blockly: Blockly, enabledAltDuplicate: true });
        return null;
      }
      ReactDOM.flushSync(() =>
        ReactDOM.createRoot(document.querySelector("#plugin")).render(React.createElement(Install)),
      );
      if (originalDrag === Blockly.Gesture.prototype.startDraggingBlock_) throw Error("Copy hook did not mount");
      Blockly.Xml.domToWorkspace(
        Blockly.Xml.textToDom(
          '<xml><block type="motion_goto" id="original" x="100" y="100"><value name="TO">' +
            '<shadow type="operator_join" id="outer"><value name="STRING1"><shadow type="motion_goto_menu" id="leaf">' +
            '<field name="TO">_random_</field></shadow></value></shadow><block type="motion_xposition"/></value></block></xml>',
        ),
        ws,
      );
      Blockly.Events.fireNow_();
      window.created = [];
      ws.addChangeListener((e) => {
        if (e.type === Blockly.Events.CREATE) created.push(e);
      });
      const rect = ws.getBlockById("original").svgPath_.getBoundingClientRect();
      return { x: rect.left + 12, y: rect.top + 12 };
    }, platform);
    if (platform === "desktop") await page.keyboard.down("Alt");
    else
      await page.evaluate(() => {
        const touches = [1, 2].map((identifier) => new Touch({ identifier, target: document.body }));
        document.dispatchEvent(new TouchEvent("touchstart", { touches }));
      });
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 230, start.y + 80, { steps: 12 });
    await page.mouse.up();
    if (platform === "desktop") await page.keyboard.up("Alt");
    await page.waitForFunction(() => created.length === 1);
    const { original, copy, eventIds } = await page.evaluate(() => {
      const ids = (el) => [el.id, el.querySelector('[type="motion_goto_menu"]').id];
      const stored = (block) => ids(block.getInput("TO").connection.getShadowDom());
      const event = created[0];
      return {
        original: stored(ws.getBlockById("original")),
        copy: stored(ws.getBlockById(event.blockId)),
        eventIds: ids(event.xml.querySelector('[type="operator_join"]')),
      };
    });
    assert.deepEqual(original, ["outer", "leaf"]);
    assert.deepEqual(eventIds, copy);
    assert.equal(new Set([...original, ...copy]).size, 4, "the inner menu belongs only to its copy");
  });
}

test("batch paste keeps extension presets, variable bindings and clipboard across repeated pastes", async (t) => {
  const page = await openWorkspace(t, "batch");
  const result = await page.evaluate(() => {
    Blockly.Blocks.copy_preset = {
      init() {
        this.appendValueInput("ARG");
      },
      domToMutation(xml) {
        this.preset = xml.cloneNode(true);
      },
      mutationToDom() {
        return this.preset.cloneNode(true);
      },
    };
    ws.createVariable("Score & bonus", "", "score-id");
    const xml = Blockly.Xml.textToDom(
      '<xml><block type="copy_preset" id="original" x="80" y="100">' +
        '<mutation blockinfo="dynamic"><value><shadow id="blue-preset"/></value>' +
        '<field name="VARIABLE" id="extension-key">Score &amp; bonus</field><mutation blockinfo="nested"/></mutation>' +
        '<value name="ARG"><SHADOW type="operator_join" id="old-outer"><value name="STRING1">' +
        '<shadow type="text" id="old-leaf"/></value></SHADOW><block type="data_variable">' +
        '<field name="VARIABLE" id="score-id">Score &amp; bonus</field></block></value></block></xml>',
    );
    Blockly.Xml.domToWorkspace(xml, ws);
    const original = ws.getBlockById("original");
    const batch = copyTest.batch.copyBatchedElements([{ original }, {}]);
    const clipboard = batch[0][0].element;
    const before = clipboard.outerHTML;
    const createdVariables = [];
    const vm = { editingTarget: { createVariable: (...args) => createdVariables.push(args) } };
    for (let i = 0; i < 2; i++) {
      copyTest.batch.pasteBatchedElements({ clientX: 300 + 100 * i, clientY: 250 }, ws, batch, vm);
    }
    const copies = ws
      .getTopBlocks(false)
      .filter((b) => b !== original)
      .map((b) => {
        const fallback = b.getInput("ARG").connection.getShadowDom();
        return {
          ids: [fallback.id, fallback.querySelector('[type="text"]').id],
          preset: b.preset.querySelector("shadow").id,
          field: b.preset.querySelector("field").id,
          blockInfo: b.preset.getAttribute("blockInfo"),
          nestedInfo: b.preset.querySelector("mutation").getAttribute("blockinfo"),
          variable: b.getInputTargetBlock("ARG").getFieldValue("VARIABLE"),
        };
      });
    return { before, after: clipboard.outerHTML, copies, createdVariables };
  });
  assert.match(result.before, /<SHADOW\b/);
  assert.equal(result.copies.length, 2);
  for (const c of result.copies) {
    assert.equal(c.preset, "blue-preset");
    assert.equal(c.field, "extension-key");
    assert.equal(c.blockInfo, "dynamic");
    assert.equal(c.nestedInfo, "nested");
    assert.equal(c.variable, "score-id");
  }
  assert.equal(new Set(["old-outer", "old-leaf", ...result.copies.flatMap((c) => c.ids)]).size, 6);
  assert.deepEqual(result.createdVariables, []);
  assert.equal(result.after, result.before);
});

test("one clipboard binds covered variables and lists per target and redoes the recorded batch", async (t) => {
  const page = await openWorkspace(t, "batch");
  const result = await page.evaluate(() => {
    ws.createVariable("Score & bonus", "", "source-score");
    ws.createVariable("Players", "list", "source-list");
    Blockly.Xml.domToWorkspace(
      Blockly.Xml.textToDom(
        '<xml><block type="data_addtolist" id="add" x="70" y="100">' +
          '<field name="LIST" id="source-list" variabletype="list">Players</field>' +
          '<value name="ITEM"><shadow type="data_variable" id="fallback">' +
          '<field name="VARIABLE" id="source-score">Score &amp; bonus</field>' +
          '</shadow><block type="motion_xposition"/></value></block>' +
          '<block type="motion_yposition" id="reporter" x="255" y="160"/></xml>',
      ),
      ws,
    );
    const batch = copyTest.batch.copyBatchedElements([
      { add: ws.getBlockById("add"), reporter: ws.getBlockById("reporter") },
      {},
    ]);
    const clipboard = () => batch[0].map(({ element }) => element.outerHTML);
    const before = clipboard();
    function snapshot(workspace) {
      const roots = workspace.getTopBlocks(false);
      const add = roots.find((b) => b.type === "data_addtolist");
      const reporter = roots.find((b) => b.type === "motion_yposition");
      const shadow = add.getInput("ITEM").connection.getShadowDom();
      const a = add.getRelativeToSurfaceXY(),
        b = reporter.getRelativeToSurfaceXY();
      return {
        ids: [add.id, reporter.id, shadow.id],
        bindings: [add.getFieldValue("LIST"), shadow.querySelector("field").id],
        offset: [b.x - a.x, b.y - a.y],
      };
    }
    function pasteInto(prepopulate) {
      const targetDiv = document.createElement("div");
      targetDiv.style.cssText = "height:400px;width:800px";
      document.body.append(targetDiv);
      const target = Blockly.inject(targetDiv, { sounds: false });
      if (prepopulate) {
        target.createVariable("Score & bonus", "", "other-score");
        target.createVariable("Players", "list", "other-list");
      }
      Blockly.Events.fireNow_();
      target.clearUndo();
      const created = [];
      const vm = { editingTarget: { createVariable: (...args) => created.push(args) } };
      Blockly.Events.setGroup("outer-operation");
      try {
        copyTest.batch.pasteBatchedElements({ clientX: 360, clientY: 330 }, target, batch, vm);
        const group = Blockly.Events.getGroup();
        Blockly.Events.setGroup(false);
        Blockly.Events.fireNow_();
        const pasted = snapshot(target);
        target.undo(false);
        Blockly.Events.fireNow_();
        const undoneCount = target.getTopBlocks(false).length;
        target.undo(true);
        Blockly.Events.fireNow_();
        return { group, created, pasted, undoneCount, redone: snapshot(target) };
      } finally {
        Blockly.Events.setGroup(false);
        target.dispose();
        targetDiv.remove();
      }
    }
    return { source: snapshot(ws), existing: pasteInto(true), empty: pasteInto(false), before, after: clipboard() };
  });
  assert.deepEqual(result.source.bindings, ["source-list", "source-score"]);
  assert.deepEqual(result.existing.pasted.bindings, ["other-list", "other-score"]);
  assert.deepEqual(result.existing.created, []);
  assert.deepEqual(result.empty.pasted.bindings, result.source.bindings);
  assert.deepEqual(result.empty.created, [
    ["source-list", "Players", "list", false],
    ["source-score", "Score & bonus", "", false],
  ]);
  for (const target of [result.existing, result.empty]) {
    assert.deepEqual(target.pasted.offset, result.source.offset);
    assert.equal(target.undoneCount, 0);
    assert.deepEqual(target.redone, target.pasted);
    assert.equal(target.group, "outer-operation");
  }
  assert.equal(new Set([result.source, result.existing.pasted, result.empty.pasted].map((s) => s.ids[2])).size, 3);
  assert.deepEqual(result.after, result.before);
});
