import { chromium } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'

const env = { ...process.env, APP_ENV: 'testing', DB_CONNECTION: 'mysql',
  DB_URL: 'mysql://invalid.invalid/ignored', DB_DATABASE: 'ignored' }
const demo = readFileSync('database/demo.sqlite')
execFileSync('php', ['setup.php'], { env, stdio: 'inherit' })
const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const host = '127.0.0.1:' + socket.address().port
await new Promise(resolve => socket.close(resolve))
const base = 'http://' + host + '/atelier'
const server = spawn('php', ['-S', host, '-t', 'public', 'public/index.php'], { env })
server.stderr.on('data', data => {
  if (!/Accepted|Closing|\[200\]/.test(data)) console.error(data.toString())
})
let browser
try {
  browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {})
  assert.equal(server.exitCode, null)
  const login = async role => {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } })
    page.setDefaultTimeout(6500)
    page.on('pageerror', console.error)
    page.on('response', r => { if (r.status() >= 400) console.error(r.status(), r.url()) })
    await page.route('**/*', route => route.request().url().startsWith(base)
      ? route.continue() : route.abort())
    await page.goto(base + '/')
    assert.equal(page.url(), base + '/login')
    await page.getByLabel('Почта').fill(role + '@atelier.test')
    await page.getByLabel('Пароль').fill('demo-' + role)
    await page.getByText('Войти').click()
    await page.getByText('Очередь', { exact: true }).waitFor()
    const cookies = await page.context().cookies()
    assert(cookies.some(c => c.name === 'vovsuda_atelier_testing' && c.path === '/atelier'))
    return page
  }
  const queue = async page => {
    const response = await page.request.get(base, { headers: { 'X-Inertia': 'true' } })
    assert.equal(response.status(), 200)
    return (await response.json()).props.orders
  }
  const post = async (page, path, data) => {
    const token = (await page.context().cookies()).find(c => c.name === 'XSRF-TOKEN')
    return (await page.request.post(base + path, { data, maxRedirects: 0,
      headers: { Accept: 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(token.value) } })).status()
  }

  const master = await login('master')
  const admin = await login('admin')
  const garment = 'Тестовое пальто ' + randomUUID().slice(0, 8)
  await admin.getByText('+ Новый заказ').click()
  for (const [field, value] of Object.entries({
    'Имя и фамилия': 'Тест Примерова', 'Телефон': '+70000000000',
    'Изделие': garment, 'Дата выдачи': '2031-05-14', 'Стоимость': '13000,51',
    'Плановая предоплата': '2100.50', 'Заметки': 'Проверить рукав',
  })) await admin.getByLabel(field).fill(value)
  await admin.getByLabel('Вид услуги').selectOption('repair')
  await admin.getByText('Создать заказ').click()
  await admin.getByText(garment).click()
  const find = async () => (await queue(admin)).find(o => o.garment === garment)
  const initial = await find()
  assert.equal(initial.deposit, 210050)
  assert.equal(initial.balance, 1300051)
  assert.deepEqual(initial.payments, [])
  assert.equal(initial.service, 'repair')
  assert.equal(initial.stage, 'sewing')
  assert.deepEqual(initial.history.map(h => [h.from_stage, h.to_stage, h.author]),
    [[null, 'sewing', 'admin@atelier.test']])
  assert.equal(await post(admin, '/orders', {
    ...initial, price: '100', deposit: '0', service: 'tailoring',
  }), 422)
  assert.equal(await post(admin, '/orders', {
    ...initial, price: '100', deposit: '100.01',
  }), 422)
  const path = '/orders/' + initial.id + '/payments'
  for (const [amount, expected] of [['2100,50', 1090001], ['900', 1000001]]) {
    const card = admin.locator('details[open]')
    await card.getByLabel('Получено').fill(amount)
    await card.getByText('Записать платёж').click()
    await card.getByLabel('Получено').evaluate(el => el.blur())
    await admin.waitForFunction(() => document.querySelector('details[open] input')?.value === '')
    assert.equal((await find()).balance, expected)
  }
  const { payments } = await find()
  assert.equal(payments.length, 2)
  assert.notEqual(payments[0].uuid, payments[1].uuid)
  const first = payments.find(p => p.amount === 210050)
  assert.equal(await post(admin, path, { uuid: first.uuid, amount: '2100.50' }), 302)
  for (const amount of ['-5', '0', '10001', '1.001']) {
    assert.equal(await post(admin, path, { uuid: randomUUID(), amount }), 422)
  }
  assert.equal((await find()).payments.length, 2)
  assert.equal((await find()).stage, 'sewing')
  const stagePath = '/orders/' + initial.id + '/stage'
  const moveTo = async (page, title, count) => {
    await page.locator('details[open]').getByRole('button', { name: title, exact: true }).click()
    await page.waitForFunction(n => document.querySelectorAll('details[open] .history li').length === n, count)
  }
  await moveTo(admin, 'Финальная отделка', 2)
  for (const [data, expected] of [
    [{ from: 'finishing', to: 'sewing' }, 422], [{ from: 'sewing', to: 'fixes' }, 422],
    [{ from: 'finishing', to: 'issued' }, 422], [{ from: 'sewing', to: 'finishing' }, 302],
    [{ from: 'finishing', to: 'fixes' }, 302], [{ from: 'fixes', to: 'ready' }, 302],
  ]) assert.equal(await post(admin, stagePath, data), expected, JSON.stringify(data))
  const staged = await find()
  assert.equal(staged.stage, 'ready')
  assert.deepEqual(staged.moves, ['fixes'])
  assert.equal(staged.undo.to, 'fixes')
  assert.equal(await post(admin, stagePath + '/undo', { change: staged.undo.id - 1 }), 422)
  assert.deepEqual(staged.history.map(h => h.to_stage), ['sewing', 'finishing', 'fixes', 'ready'])
  assert(staged.history.every(h => h.author === 'admin@atelier.test' && !h.revert
    && /^\d{4}-\d\d-\d\d \d\d:\d\d/.test(h.created_at)))
  assert.equal(staged.balance, 1000001)
  assert.equal(staged.payments.length, 2)

  const pattern = garment + ' по лекалам'
  assert.equal(await post(admin, '/orders', {
    ...initial, garment: pattern, price: '100', deposit: '0', service: 'pattern',
  }), 302)
  const plain = (await queue(admin)).find(o => o.garment === pattern)
  assert.deepEqual([plain.stage, plain.moves, plain.undo], ['sewing', ['fixes', 'finishing'], null])
  assert.equal(await post(admin, '/orders/' + plain.id + '/stage', { from: 'sewing', to: 'ready' }), 422)
  assert.equal(await post(admin, '/orders/' + plain.id + '/stage/undo', { change: 1 }), 422)

  await master.getByText('Обновить').click()
  await master.getByText(garment, { exact: true }).click()
  const masterCard = master.locator('details[open]')
  await masterCard.getByText('Проверить рукав').waitFor()
  assert.equal(await masterCard.locator('.stage b').textContent(), 'Готово к выдаче')
  await moveTo(master, 'Вернуть в «Вносим правки»', 5)
  await moveTo(master, 'Вернуть в «Финальная отделка»', 6)
  await moveTo(master, 'Готово к выдаче', 7)
  await moveTo(master, 'Вносим правки', 8)
  assert.equal(await masterCard.locator('.stage b').textContent(), 'Вносим правки')
  assert.equal(await post(master, stagePath + '/undo', { change: staged.undo.id }), 302)
  const reworked = await find()
  assert.equal(reworked.stage, 'fixes')
  assert.deepEqual(reworked.history.slice(4).map(h => [h.from_stage, h.to_stage, h.revert, h.author]), [
    ['ready', 'fixes', true, 'master@atelier.test'], ['fixes', 'finishing', true, 'master@atelier.test'],
    ['finishing', 'ready', false, 'master@atelier.test'], ['ready', 'fixes', false, 'master@atelier.test'],
  ])
  assert.deepEqual([reworked.balance, reworked.payments.length], [1000001, 2])
  assert(await master.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.ATELIER_SCREENSHOT) {
    await master.screenshot({ path: process.env.ATELIER_SCREENSHOT, fullPage: true })
  }
  const orders = await queue(master)
  assert(orders.some(o => o.id === initial.id))
  for (const order of orders) {
    assert.deepEqual(Object.keys(order).sort(),
      ['customer','due','garment','history','id','moves','notes','phone','service','stage','undo'])
  }
  const html = await (await master.request.get(base)).text()
  assert(!/price|deposit|payments|balance|1300051/.test(html))
  assert.equal(await post(master, path, { amount: '10', uuid: randomUUID() }), 403)
  assert.equal(await post(master, '/orders', { role: 'admin' }), 403)
  assert.equal((await find()).history.length, 8)
  assert.equal((await master.request.post(base + '/orders')).status(), 419)
  await admin.getByText('Выйти').click()
  await admin.getByText('Вход в ателье').waitFor()
  assert.equal((await admin.request.get(base, { maxRedirects: 0 })).status(), 302)
  assert.deepEqual(readFileSync('database/demo.sqlite'), demo)
  console.log('OK: admin create, service, stage transitions, repair skips, undo, master stage moves, history, two receipts, replay, validation, master mobile queue, HTML/JSON, 403, CSRF, demo DB unchanged')
} finally {
  await browser?.close()
  server.kill()
}
