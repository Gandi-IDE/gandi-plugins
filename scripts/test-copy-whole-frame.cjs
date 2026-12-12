// Run with Node, Playwright/Chromium and the Gandi Blocks, VM and Storage web builds:
// GANDI_BLOCKS_DIR=/path/to/gandi-blocks GANDI_VM_DIR=/path/to/scratch-vm node scripts/test-copy-whole-frame.cjs
// Storage defaults to the scratch-storage directory next to scratch-vm.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

function loadPluginModule(name, file) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  });
  return `{
    const exports = {};
    const require = (id) => pluginModules[id];
    ${outputText}
    pluginModules[${JSON.stringify(name)}] = exports;
  }`;
}

async function openEditor(browser, { rtl = false, mobile = false } = {}) {
  const blocksDir = process.env.GANDI_BLOCKS_DIR || path.dirname(require.resolve("@xigua/gandi-blocks/package.json"));
  const vmDir = process.env.GANDI_VM_DIR || path.dirname(require.resolve("@xigua/scratch-vm/package.json"));
  const storageDir = process.env.GANDI_STORAGE_DIR || path.join(vmDir, "../scratch-storage");
  const reactDir = path.dirname(require.resolve("react/package.json"));
  const reactDomDir = path.dirname(require.resolve("react-dom/package.json"));
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setContent('<div id="plugin"></div><div id="workspace" style="height:650px;width:1050px"></div>');
  for (const script of [
    path.join(blocksDir, "dist/web/vertical.js"),
    path.join(vmDir, "dist/web/scratch-vm.js"),
    path.join(storageDir, "dist/web/scratch-storage.js"),
    path.join(reactDir, "umd/react.development.js"),
    path.join(reactDomDir, "umd/react-dom.development.js"),
  ]) {
    await page.addScriptTag({ path: script });
  }
  const plugin = mobile ? "mobile-code-batch-select" : "code-batch-select";
  await page.addScriptTag({
    content: [
      "const pluginModules = { react: React };",
      loadPluginModule("utils/index", "src/utils/index.ts"),
      loadPluginModule("utils/block-flasher", "src/utils/block-flasher.ts"),
      loadPluginModule("utils/block-helper", "src/utils/block-helper.ts"),
      loadPluginModule("keyboard", `src/plugins/${plugin}/useKeyDownOperate.ts`),
      loadPluginModule("menu", `src/plugins/${plugin}/useRightContextMenu.ts`),
    ].join("\n"),
  });

  await page.evaluate(async (rtl) => {
    // The editor host exposes Utils on the Blockly object it passes to plugins.
    Blockly.Utils ||= Blockly.utils;
    const workspace = Blockly.inject("workspace", { rtl, sounds: false });
    const storage = new ScratchStorage();
    let vm;
    async function loadProject(project) {
      vm = new VirtualMachine();
      vm.attachStorage(storage);
      await vm.loadProject(project);
      vm.setEditingTarget(vm.runtime.targets.find((target) => !target.isStage).id);
      vm.once("workspaceUpdate", ({ xml }) => {
        Blockly.Events.disable();
        try {
          workspace.clear();
          Blockly.Xml.domToWorkspace(Blockly.Xml.textToDom(xml), workspace);
        } finally {
          Blockly.Events.enable();
        }
      });
      vm.emitWorkspaceUpdate();
    }

    const assetId = storage.defaultAssetId.ImageVector;
    const target = {
      variables: {},
      lists: {},
      broadcasts: {},
      blocks: {},
      comments: {},
      sounds: [],
      costumes: [{ name: "Default", assetId, dataFormat: "svg", md5ext: `${assetId}.svg` }],
    };
    await loadProject(
      JSON.stringify({
        targets: [
          { ...target, isStage: true, name: "Stage" },
          { ...target, isStage: false, name: "Sprite" },
        ],
        monitors: [],
        extensions: [],
        meta: { semver: "3.0.0", vm: "0.2.0", agent: "" },
      }),
    );
    workspace.addChangeListener((event) => {
      if (event.type.startsWith("frame_")) vm.frameListener(event);
      else vm.blockListener(event);
    });

    // Model an extension that uses a mutation-owned shadow ID as a preset key.
    Object.assign(Blockly.Blocks.motion_xposition, {
      domToMutation(xml) {
        this.reviewPreset = xml.cloneNode(true);
      },
      mutationToDom() {
        return this.reviewPreset?.cloneNode(true) ?? null;
      },
    });
    const blockX = (x) => (rtl ? workspace.getWidth() - x : x);
    const xml = `<xml>
      <block type="motion_goto" id="owner" x="${blockX(100)}" y="80">
        <value name="TO"><shadow type="motion_goto_menu" id="menu"><field name="TO">_random_</field></shadow></value>
        <next><block type="motion_ifonedgebounce" id="bounce"/></next>
      </block>
      <block type="motion_xposition" id="second-member" x="${blockX(150)}" y="150">
        <mutation><value><shadow id="blue-preset"/></value></mutation>
      </block>
      <block type="motion_yposition" id="standalone" x="${blockX(0)}" y="300"/>
      <custom-frameset>
        <custom-frame id="frame" title="Demo" color="#d0d0dd" x="87" y="36" width="245" height="190"
          blocks="owner second-member"/>
        <custom-frame id="empty" title="Empty" color="#edcba0" x="300" y="0" width="160" height="100"/>
      </custom-frameset>
    </xml>`;
    Blockly.Xml.domToWorkspace(Blockly.Xml.textToDom(xml), workspace);
    workspace.getFrameById("frame").svgRect_.setAttribute("data-test-source-frame", "");
    const positions = (coordinates) =>
      Object.fromEntries(Object.entries(coordinates).map(([key, value]) => [key, Number(value.toFixed(6))]));
    const props = { blockly: Blockly, workspace, vm, intl: { formatMessage: ({ id }) => id } };
    const root = ReactDOM.createRoot(document.getElementById("plugin"));
    ReactDOM.flushSync(() =>
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(pluginModules.keyboard.default, props),
          React.createElement(pluginModules.menu.default, props),
        ),
      ),
    );

    window.editor = {
      select(frames, blocks = []) {
        Blockly.batchSelectedElements = [
          Object.fromEntries(blocks.map((id) => [id, workspace.getBlockById(id)])),
          Object.fromEntries(
            frames.map((id) => {
              const frame = workspace.getFrameById(id);
              frame.boxed = true;
              return [id, frame];
            }),
          ),
        ];
      },
      clipboard() {
        return Blockly.clipboardBatchElements.flat().map(({ element }) => element.outerHTML);
      },
      state() {
        return {
          frames: Object.fromEntries(
            workspace.getTopFrames().map((frame) => [
              frame.id,
              {
                title: frame.title,
                color: frame.color,
                ...positions(frame.getBoundingFrameRect()),
                roots: frame.getBlockIds(),
              },
            ]),
          ),
          blocks: Object.fromEntries(
            workspace.getTopBlocks(false).map((block) => {
              const menu = block.getInputTargetBlock("TO");
              return [
                block.id,
                {
                  type: block.type,
                  ...positions(block.getRelativeToSurfaceXY()),
                  frame: block.isInFrame()?.id ?? null,
                  next: block.getNextBlock()?.id ?? null,
                  menu: menu?.id ?? null,
                  option: menu?.getFieldValue("TO") ?? null,
                  preset: block.reviewPreset?.querySelector("shadow")?.id ?? null,
                },
              ];
            }),
          ),
        };
      },
      point(clientX, clientY) {
        return Blockly.Utils.getMouseVectorPosition({ clientX, clientY }, workspace);
      },
      vmFrameCount() {
        return Object.keys(vm.editingTarget.frames._frames).length;
      },
      undo(redo) {
        workspace.undo(redo);
      },
      async reopen() {
        await loadProject(await vm.saveProjectSb3("arraybuffer"));
      },
      removeFrame(id) {
        workspace.getFrameById(id).dispose();
      },
    };
  }, rtl);

  await page.waitForFunction(() => editor.vmFrameCount() === 2);
  return { page, pageErrors };
}

function checkPosition(actual, expected) {
  // The Blocks XML importer rounds block positions to whole workspace units.
  assert.ok(
    Math.abs(actual.x - expected.x) < 1.01 && Math.abs(actual.y - expected.y) < 1.01,
    `Expected position (${expected.x}, ${expected.y}), got (${actual.x}, ${actual.y})`,
  );
}

function checkFrameCopy(state, id, original, offset) {
  const frame = state.frames[id];
  assert.deepEqual(
    [frame.title, frame.color, frame.width, frame.height],
    [
      original.frames.frame.title,
      original.frames.frame.color,
      original.frames.frame.width,
      original.frames.frame.height,
    ],
  );
  checkPosition(frame, { x: original.frames.frame.x + offset.x, y: original.frames.frame.y + offset.y });
  assert.equal(frame.roots.length, 2);
  const owner = state.blocks[frame.roots.find((root) => state.blocks[root]?.type === "motion_goto")];
  const member = state.blocks[frame.roots.find((root) => state.blocks[root]?.type === "motion_xposition")];
  assert.ok(owner && member);
  for (const [copy, source] of [
    [owner, original.blocks.owner],
    [member, original.blocks["second-member"]],
  ]) {
    assert.equal(copy.frame, id);
    checkPosition(copy, { x: source.x + offset.x, y: source.y + offset.y });
  }
  assert.ok(owner.next && owner.next !== original.blocks.owner.next);
  assert.ok(owner.menu && owner.menu !== original.blocks.owner.menu);
  assert.equal(owner.option, "_random_");
  assert.equal(member.preset, "blue-preset", "a frame copy must keep its members' extension preset keys");
  return owner.menu;
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  try {
    const { page, pageErrors } = await openEditor(browser);
    const original = await page.evaluate(() => editor.state());
    await page.evaluate(() => editor.select(["frame"]));
    await page.keyboard.press("ControlOrMeta+c");
    const clipboard = await page.evaluate(() => editor.clipboard());
    assert.equal(clipboard.length, 1);
    assert.match(clipboard[0], /^<custom-frame/);

    const copies = [];
    const menuIds = new Set([original.blocks.owner.menu]);
    for (const [x, y] of [
      [475, 200],
      [695, 375],
    ]) {
      await page.mouse.move(x, y);
      const point = await page.evaluate(([x, y]) => editor.point(x, y), [x, y]);
      await page.keyboard.press("ControlOrMeta+v");
      const state = await page.evaluate(() => editor.state());
      const newFrames = Object.keys(state.frames).filter((id) => !original.frames[id]);
      assert.equal(newFrames.length, copies.length + 1, "whole-frame paste should create exactly one frame");
      assert.equal(Object.keys(state.blocks).length, 3 + 2 * newFrames.length);
      const id = newFrames.find((frameId) => !copies.includes(frameId));
      menuIds.add(checkFrameCopy(state, id, original, { x: point.x - 87, y: point.y - 36 }));
      copies.push(id);
      assert.deepEqual(await page.evaluate(() => editor.clipboard()), clipboard);
    }
    assert.equal(menuIds.size, 3);

    await page.waitForFunction(() => editor.vmFrameCount() === 4);
    const bothPasted = await page.evaluate(() => editor.state());
    await page.evaluate(() => editor.undo(false));
    const undone = await page.evaluate(() => editor.state());
    assert.deepEqual(Object.keys(undone.frames).sort(), [...Object.keys(original.frames), copies[0]].sort());
    assert.equal(Object.keys(undone.blocks).length, 5);
    await page.evaluate(() => editor.undo(true));
    const redone = await page.evaluate(() => editor.state());
    assert.deepEqual(redone, bothPasted);
    await page.evaluate((id) => editor.removeFrame(id), copies[0]);
    await page.waitForFunction(() => editor.vmFrameCount() === 3);
    const beforeReopen = await page.evaluate(() => editor.state());
    assert.equal(Object.keys(beforeReopen.blocks).length, 5);
    assert.equal(beforeReopen.frames[copies[0]], undefined);
    assert.deepEqual(beforeReopen.frames.frame, original.frames.frame);
    assert.deepEqual(beforeReopen.blocks.owner, original.blocks.owner);
    await page.evaluate(() => editor.reopen());
    assert.deepEqual(await page.evaluate(() => editor.state()), beforeReopen);
    assert.deepEqual(pageErrors, []);
    console.log("Passed two whole-frame pastes, extension presets, undo/redo, deletion and SB3 reopen.");

    for (const rtl of [false, true]) {
      const { page, pageErrors } = await openEditor(browser, { rtl, mobile: true });
      const original = await page.evaluate(() => editor.state());
      await page.evaluate(() => editor.select(["frame", "empty"], ["standalone"]));
      const [x, y] = [615, 470];
      const point = await page.evaluate(([x, y]) => editor.point(x, y), [x, y]);
      if (rtl) {
        await page.keyboard.press("ControlOrMeta+c");
        await page.mouse.move(x, y);
        await page.keyboard.press("ControlOrMeta+v");
      } else {
        await page.locator("[data-test-source-frame]").click({ button: "right", position: { x: 210, y: 25 } });
        await page.getByText("plugins.codeBatchSelect.duplicate.all", { exact: true }).click();
        await page.mouse.click(x, y, { button: "right" });
        await page.getByText("plugins.codeBatchSelect.paste.all", { exact: true }).click();
      }
      const state = await page.evaluate(() => editor.state());
      const frameIds = Object.keys(state.frames).filter((id) => !original.frames[id]);
      assert.equal(frameIds.length, 2);
      const empty = frameIds.find((id) => state.frames[id].title === "Empty");
      const standalone = Object.keys(state.blocks).find((id) => !original.blocks[id] && !state.blocks[id].frame);
      assert.deepEqual(state.frames[empty].roots, []);
      checkPosition(state.frames[empty], { x: point.x + 300, y: point.y });
      checkFrameCopy(
        state,
        frameIds.find((id) => id !== empty),
        original,
        point,
      );
      assert.equal(state.blocks[standalone].type, original.blocks.standalone.type);
      checkPosition(state.blocks[standalone], { x: point.x, y: point.y + 300 });
      assert.equal(Object.keys(state.blocks).length, 6);
      assert.deepEqual(pageErrors, []);
      await page.close();
      console.log(`Passed mixed frame, empty frame and loose block in ${rtl ? "RTL" : "LTR"} using mobile plugin.`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
