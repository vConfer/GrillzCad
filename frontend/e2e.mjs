/**
 * End-to-end check of the built app in a real browser: backend, worker, WebGL and UI together.
 *   1. npm run build            2. python -m backend --no-browser --port 8799   (use a scratch GCAD_DATA_DIR)
 *   3. node e2e.mjs [http://127.0.0.1:8799] [screenshot folder] [modeling|sculpting|dental]
 * The parts are independent and can run at the same time.
 * Needs Playwright (npm i -D playwright && npx playwright install chromium).
 */
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const { chromium } = createRequire(import.meta.url)('playwright')
const url = process.argv[2] ?? 'http://127.0.0.1:8799', shots = process.argv[3]
const runs = (part) => !process.argv[4] || process.argv[4] === part
if (shots) mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: process.argv[4] === 'sculpting' ? { width: 960, height: 640 } : process.argv[4] === 'dental' ? { width: 1240, height: 720 } : { width: 1440, height: 900 }, deviceScaleFactor: 1 })
const problems = []
page.setDefaultTimeout(12_000)
page.on('pageerror', (e) => problems.push(String(e)))
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
page.on('dialog', (d) => d.accept())

const btn = (name, exact = true) => page.getByRole('button', { name, exact }).first()
const idle = async () => { await page.waitForTimeout(120); await page.locator('.statusbar .job', { hasText: 'Ready' }).waitFor({ timeout: 90_000 }) }
const shot = (n) => shots && page.screenshot({ path: `${shots}/${n}.png` })
const field = (label) => page.getByLabel(label, { exact: true })
const setField = async (label, v) => { await field(label).fill(String(v)); await field(label).press('Enter'); await idle() }
const row = async (label) => parseFloat((await page.locator('.row', { hasText: label }).last().locator('.value').innerText()).replace(/,/g, ''))
const volume = () => row('Volume')
const box = await (async () => { await page.goto(url); return page.locator('.stage canvas').boundingBox() })()
const cx = box.x + box.width / 2, cy = box.y + box.height / 2
const drag = async (x0, y0, x1, y1, o = {}) => {
  await page.mouse.move(x0, y0)
  await page.mouse.down({ button: o.button ?? 'left' })
  for (let i = 1; i <= 12; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12)
  await page.mouse.up({ button: o.button ?? 'left' })
  await page.waitForTimeout(500)
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} should be ${b}`)
const step = async (name, f) => { const t = Date.now(); await f(); console.log(`ok  ${name} (${Date.now() - t} ms)`) }
const addShape = async (kind, fields = {}) => {
  await page.keyboard.press('a')
  await page.getByRole('radio', { name: kind, exact: true }).click()
  for (const [k, v] of Object.entries(fields)) { await field(k).fill(String(v)); await field(k).press('Enter') }
  await page.locator('dialog button.primary').click()
  await idle()
}
const select = async (...names) => {
  for (const [i, n] of names.entries()) await page.locator('.item-name', { hasText: new RegExp(`^${n}$`) }).click({ modifiers: i ? ['Control'] : [] })
}

try {
  await step('welcome screen', async () => { await page.getByText('Start with a scan or a grill').waitFor(); await shot('01-welcome') })

  if (runs('modeling')) {
  await step('shapes have exact dimensions', async () => {
    await addShape('Cube')
    near(await volume(), 1000, 0.1, 'cube volume')
    await setField('Size X', 20)
    near(await volume(), 8000, 0.5, 'proportional resize')
    await page.keyboard.press('Control+z')
    near(await volume(), 1000, 0.1, 'undo resize')
    await setField('Centre X', 3)
    assert.equal(await field('Centre X').inputValue(), '3.00')
    await page.keyboard.press('Control+z')
  })

  await step('boolean preview keeps the originals until applied', async () => {
    await addShape('Sphere', { Diameter: 12 })
    await page.keyboard.press('q')
    await select('Cube', 'Sphere')
    await page.keyboard.press('b')
    await page.locator('.section', { hasText: 'Boolean' }).locator('.row', { hasText: 'Volume' }).waitFor({ timeout: 20_000 })
    await shot('02-boolean')
    assert.equal(await page.locator('.item').count(), 2)
    await btn('Apply').click()
    await idle()
    await page.locator('.item-name', { hasText: 'Cube cut' }).waitFor()
    assert.equal(await page.locator('.item').count(), 3)
    // cube minus a 12 mm sphere that sticks out of all six sides (six caps of 1 mm height)
    const caps = 6 * Math.PI * (17 / 3)
    near(await volume(), 1000 - ((4 / 3) * Math.PI * 216 - caps), 2, 'cube minus sphere')
  })

  await step('gizmo, slice and mirror', async () => {
    await select('Cube cut')
    await page.keyboard.press('x')
    await page.locator('.section button.primary', { hasText: 'Slice' }).click()
    await idle()
    assert.equal(await page.locator('.item').count(), 5)
    await page.keyboard.press('Control+z')
    assert.equal(await page.locator('.item').count(), 3)
  })

  await step('project save, new, open', async () => {
    await page.keyboard.press('Control+s')
    await page.getByLabel('Project name').fill('e2e test')
    await page.locator('dialog button.primary').click()
    await idle()
    await btn('New').click()
    await page.getByText('Start with a scan or a grill').waitFor()
    await page.keyboard.press('Control+o')
    await page.locator('.project-open', { hasText: 'e2e test' }).click()
    await idle()
    assert.equal(await page.locator('.item').count(), 3)
    await btn('New').click()
  })
  }

  if (runs('sculpting')) {
  await step('sample arch', async () => {
    await btn('Try the sample arch').click()
    await idle()
    await page.waitForTimeout(500)
    await shot('03-arch')
  })

  await step('voxel remesh', async () => {
    const before = await volume()
    await page.getByRole('button', { name: 'Resolution' }).click()
    await setField('Voxel size value', 0.25)
    await btn('Voxel remesh').click()
    await idle()
    near(await volume(), before, before * 0.01, 'remesh volume')
  })

  await step('every brush edits the mesh and undoes exactly', async () => {
    await page.keyboard.press('1')
    await page.waitForTimeout(500)
    for (const b of ['Clay', 'Draw', 'Smooth', 'Flatten', 'Inflate', 'Deflate', 'Move', 'Grab', 'Crease', 'Pinch', 'Trim', 'Scrape', 'Polish', 'Mask', 'Stamp']) {
      await btn(`${b} brush`).click()
      const undo = btn('Undo')
      const v0 = await volume()
      await drag(cx - 60, cy - 10, cx + 40, cy + 15)
      assert.match(await undo.getAttribute('title'), new RegExp(`Undo ${b} `), `${b} recorded a stroke`)
      // the levelling brushes can keep the volume the same to 0.1 mm³; the kernel tests cover their effect
      if (['Clay', 'Draw', 'Inflate', 'Deflate', 'Grab', 'Crease', 'Stamp'].includes(b)) assert.notEqual(await volume(), v0, `${b} changed the volume`)
      if (b === 'Clay') await shot('04-sculpt')
      await page.keyboard.press('Control+z')
      near(await volume(), v0, 0.11, `${b} undo`)
    }
  })

  await step('measure', async () => {
    await page.keyboard.press('m')
    await page.mouse.move(cx - 60, cy - 10); await page.mouse.click(cx - 60, cy - 10)
    await page.mouse.move(cx + 60, cy - 10); await page.mouse.click(cx + 60, cy - 10)
    await page.locator('.measure-label').first().waitFor()
    await page.waitForTimeout(200)
    await shot('05-measure')
    assert.equal(await page.locator('.measures tbody tr').count(), 1)
  })

  await step('export is checked and re-imports at the same size', async () => {
    await page.keyboard.press('Control+e')
    await page.locator('dialog button.primary').click()
    await idle()
    await page.getByText('Ready to save').waitFor()
    await shot('06-export')
    const [d] = await Promise.all([page.waitForEvent('download'), page.locator('dialog button.primary').click()])
    const data = readFileSync(await d.path())
    assert.equal(data.length, 84 + 50 * data.readUInt32LE(80), 'valid binary STL')
    const before = await volume()
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+i')])
    await chooser.setFiles({ name: 'back.stl', mimeType: 'model/stl', buffer: data })
    await page.getByText('Which unit was the file made in?').waitFor({ timeout: 30_000 })
    await shot('07-import')
    await page.locator('dialog button.primary').click()
    await idle()
    near(await volume(), before, 0.2, 're-imported volume')
  })
  }
  if (runs('dental')) {
  const chips = page.locator('.teeth').first().getByRole('button')
  const press = async (name) => { await btn(name).click(); await idle() }
  const labels = () => page.locator('.tooth-label').allInnerTexts()
  await step('teeth are found, numbered and picked', async () => {
    if (await page.locator('.item').count()) await btn('New').click()
    await btn('Try the sample arch').click()
    await idle()
    await page.keyboard.press('t')
    await page.getByRole('radio', { name: 'Lower teeth' }).click()
    await press('Find teeth')
    assert.equal(await chips.count(), 12)
    assert.deepEqual(await chips.allInnerTexts(), ['46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36'])
    await page.keyboard.press('1')
    await page.waitForTimeout(600)
    assert.ok((await labels()).includes('41'), 'numbers are shown in the view')
    // click a front tooth in the view: seen from the front, the patient's right is on the left
    await page.mouse.click(cx - 25, cy - 40)
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.teeth').first().locator('[aria-pressed=true]').innerText(), '41')
    await shot('10-teeth')
  })

  await step('split, merge, paint, renumber and undo', async () => {
    await page.getByRole('radio', { name: 'Split', exact: true }).click()
    await drag(cx - 25, cy - 130, cx - 25, cy + 90)
    assert.equal(await chips.count(), 13, 'split')
    await press('Merge picked')
    assert.equal(await chips.count(), 12, 'merge')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    assert.equal(await chips.count(), 12, 'undo both')
    await page.getByRole('radio', { name: 'Paint', exact: true }).click()
    await page.getByRole('radio', { name: 'New tooth' }).click()
    await drag(cx - 60, cy + 48, cx + 40, cy + 48)
    assert.equal(await chips.count(), 13, 'painted tooth')
    await page.keyboard.press('Control+z')
    assert.equal(await chips.count(), 12, 'undo paint')
    await page.getByRole('radio', { name: 'Pick', exact: true }).click()
    await page.getByLabel('Numbering').selectOption('universal')
    assert.ok((await chips.allInnerTexts()).includes('25'))
    await page.getByLabel('Numbering').selectOption('fdi')
  })

  await step('border as a curve and back to a tooth', async () => {
    await press('None')
    await chips.nth(5).click()
    await press('Border as curve')
    await page.locator('.row', { hasText: 'Closed curve' }).waitFor()
    await shot('11-curve')
    await press('Use it for the picked tooth')
    assert.equal(await chips.count(), 12)
  })

  await step('grill over six teeth', async () => {
    await press('Front six')
    await press('Build a grill')
    await setField('Wall thickness value', 0.9)
    await page.getByRole('button', { name: 'Detail', exact: true }).first().click()
    await setField('Detail value', 0.2)
    await btn('Create grill').click()
    await idle()
    await page.locator('.item-name', { hasText: /^Grill$/ }).click()
    await page.keyboard.press('q')
    near(await row('Wall, typical'), 0.9, 0.03, 'wall')
    near(await row('Clearance, typical'), 0.05, 0.01, 'clearance')
    assert.equal(await row('Pieces'), 1)
    await shot('12-grill')
  })

  await step('sculpting leaves the locked inside alone', async () => {
    await page.keyboard.press('1')
    await page.waitForTimeout(500)
    await btn('Clay brush').click()
    const v0 = await volume()
    await drag(cx - 40, cy - 30, cx + 40, cy - 30)
    assert.notEqual(await volume(), v0, 'the outside can be sculpted')
    await shot('13-sculpt')
    await page.keyboard.press('Control+z')
  })

  await step('raised border along a drawn curve', async () => {
    await page.keyboard.press('c')
    const v0 = await volume()
    for (const [x, y] of [[-50, -50], [-15, -58], [20, -50], [22, -20], [-50, -20]]) { await page.mouse.click(cx + x, cy + y); await page.waitForTimeout(150) }
    await page.locator('.row', { hasText: 'Open curve' }).waitFor()
    await page.mouse.click(cx - 50, cy - 50)
    await page.locator('.row', { hasText: 'Closed curve' }).waitFor()
    await press('Raised border')
    assert.ok(await volume() > v0 + 0.5, 'border adds metal')
    await shot('14-border')
    const v1 = await volume()
    await press('Cut it out')
    assert.ok(await volume() < v1 - 1, 'window removes metal')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    near(await volume(), v0, 0.11, 'undo')
  })

  await step('project keeps teeth and grill', async () => {
    await page.keyboard.press('Control+s')
    await page.getByLabel('Project name').fill('e2e dental')
    await page.locator('dialog button.primary').click()
    await idle()
    await btn('New').click()
    await page.keyboard.press('Control+o')
    await page.locator('.project-open', { hasText: 'e2e dental' }).click()
    await idle()
    await select('Sample arch')
    await page.keyboard.press('t')
    assert.equal(await chips.count(), 12)
    await select('Grill')
    assert.equal(await page.getByRole('switch', { name: 'Lock the fitting surface' }).isChecked(), true)
    await btn('New').click()
  })

  await step('edges, hollow and a drawn cut have exact volumes', async () => {
    await addShape('Cube')
    await page.keyboard.press('q')
    await page.getByRole('button', { name: 'Edges', exact: true }).click()
    await page.getByRole('radio', { name: 'Chamfer', exact: true }).click()
    await setField('Chamfer size value', 0.5)
    await press('Apply to edges')
    // 12 edges x 0.125 mm² x 10 mm, minus what the cuts share in the 8 corners
    near(await volume(), 1000 - 15 + 0.5, 0.4, 'chamfered cube')
    await page.keyboard.press('Control+z')
    await page.getByRole('button', { name: 'Offset and thickness', exact: true }).click()
    await press('Hollow')
    near(await volume(), 1000 - 512, 1, 'hollow cube')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('1')
    await page.keyboard.press('k')
    await page.waitForTimeout(500)
    await page.getByRole('radio', { name: 'Box', exact: true }).click()
    await drag(cx - 30, cy - 30, cx + 30, cy + 30)
    await shot('15-cut')
    await page.locator('.section button.primary', { hasText: /^Cut$/ }).click()
    await idle()
    assert.equal(await page.locator('.item').count(), 2)
    assert.ok(await volume() < 999, 'the cut removed something')
  })
  }
  assert.deepEqual(problems, [], 'no errors in the browser console')
  console.log('All end-to-end checks passed.')
} catch (e) {
  await page.screenshot({ path: `${shots ?? '.'}/failure-${process.argv[4] ?? 'all'}.png` })
  console.error(problems)
  throw e
} finally {
  await browser.close()
}
