// Run with Node, Playwright/Chromium and an unpacked @xigua/gandi-blocks:
// GANDI_BLOCKS_DIR=/path/to/gandi-blocks node scripts/test-blockinput.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

async function main() {
  const blocksDir = process.env.GANDI_BLOCKS_DIR || path.dirname(require.resolve("@xigua/gandi-blocks/package.json"));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.setContent('<div id="workspace" style="height:600px;width:800px"></div>');
    await page.addScriptTag({ path: path.join(blocksDir, "dist/web/vertical.js") });
    const source = fs.readFileSync(path.join(__dirname, "../src/plugins/witcat-blockinput/lineText.js"));
    await page.evaluate(
      async (url) => {
        const { default: plugin } = await import(url);
        plugin.init(Blockly);
        plugin.textarea(Blockly);
        const workspace = Blockly.inject("workspace", { sounds: false });
        for (const [id, type, name, value, y] of [
          ["first", "math_number", "NUM", "3", 40],
          ["next", "math_number", "NUM", "401", 120],
          ["text", "text", "TEXT", "original", 200],
        ]) {
          const block = workspace.newBlock(type, "blockinput-" + id);
          block.setFieldValue(value, name);
          block.initSvg();
          block.render();
          block.moveBy(50, y);
          block.getField(name).getSvgRoot().setAttribute("data-test-field", id);
        }
      },
      "data:text/javascript;base64," + source.toString("base64"),
    );

    const open = async (id) => {
      await page.locator('[data-test-field="' + id + '"]').click();
      return page.locator(".blocklyHtmlInput:focus");
    };
    const read = (id, name = "NUM") =>
      page.evaluate(
        ([id, name]) =>
          Blockly.getMainWorkspace()
            .getBlockById("blockinput-" + id)
            .getFieldValue(name),
        [id, name],
      );
    const first = await open("first");
    await first.press("ControlOrMeta+a");
    await first.pressSequentially("1476");
    await first.press("Enter");
    const next = await open("next");
    assert.equal(await read("first"), "1476", "opening the next field must preserve the committed number");
    await next.fill("411");
    await next.press("Enter");
    await page.locator(".blocklyHtmlInput").waitFor({ state: "detached" });

    const text = await open("text");
    await text.fill("first");
    await text.press("Enter");
    await text.pressSequentially("second");
    await open("first");
    assert.equal(await read("text", "TEXT"), "first\nsecond");
    assert.equal(await read("next"), "411");

    const edit = page.locator(".blocklyHtmlInput:focus");
    await edit.fill("98");
    await edit.press("Escape");
    const textAgain = await open("text");
    assert.equal(await read("first"), "1476", "Escape restores the original number");
    await textAgain.fill("discard");
    await textAgain.press("Escape");
    await open("next");
    assert.equal(await read("text", "TEXT"), "first\nsecond", "Escape restores the multiline text");
    console.log("Passed number commit, multiline text and Escape in Gandi Blockly.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
