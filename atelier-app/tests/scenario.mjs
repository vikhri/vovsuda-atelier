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
// Лимиты загрузки как на стенде: 5 файлов по 10 МБ.
const server = spawn('php', ['-d', 'upload_max_filesize=10M', '-d', 'post_max_size=60M', '-S', host, '-t', 'public', 'public/index.php'], { env })
server.stderr.on('data', data => {
  if (!/Accepted|Closing|\[200\]/.test(data)) console.error(data.toString())
})
let browser
try {
  browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {})
  assert.equal(server.exitCode, null)
  const up = await fetch(base + '/up')
  assert.equal(up.status, 200)
  assert.equal(await up.text(), 'ok')
  assert.equal(up.headers.get('set-cookie'), null)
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
    await page.getByRole('heading', { name: 'Очередь' }).waitFor()
    const cookies = await page.context().cookies()
    assert(cookies.some(c => c.name === 'vovsuda_atelier_testing' && c.path === '/atelier'))
    assert(cookies.some(c => c.name === 'vovsuda_atelier_xsrf_testing' && c.path === '/atelier'))
    assert(!cookies.some(c => c.name === 'XSRF-TOKEN'))
    return page
  }
  const queue = async page => {
    const response = await page.request.get(base, { headers: { 'X-Inertia': 'true' } })
    assert.equal(response.status(), 200)
    return (await response.json()).props.orders
  }
  const post = async (page, path, data) => {
    const token = (await page.context().cookies()).find(c => c.name === 'vovsuda_atelier_xsrf_testing')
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
    await admin.waitForFunction(() => document.querySelector('details[open] input[inputmode=decimal]')?.value === '')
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
  // #4: примерки, итог, неявка, выдача, доставка и входящая вещь.
  const until = async check => {
    for (let i = 0; i < 60; i++) { if (await check()) return; await admin.waitForTimeout(100) }
    throw new Error('Условие не выполнилось: ' + check)
  }
  const byId = async (page, id) => (await queue(page)).find(o => o.id === id)
  const card = (page, title) => page.locator('details', { has: page.getByText(title, { exact: true }) })
  const open = async (page, title) => {
    await Promise.all([
      page.waitForResponse(r => r.request().method() === 'GET' && r.request().headers()['x-inertia'] === 'true'),
      page.getByText('Обновить').click(),
    ])
    await page.evaluate(() => new Promise(requestAnimationFrame))
    const c = card(page, title)
    if (!await c.evaluate(d => d.open)) await c.locator('summary').click()
    return c
  }
  const fitPath = '/orders/' + plain.id + '/meetings'
  const meeting = async () => (await byId(admin, plain.id)).meetings.at(-1)
  const status = async (page, action, extra = {}) => {
    const m = await meeting()
    return post(page, fitPath + '/' + m.id + '/status', { action, from: m.status, ...extra })
  }

  let fit = await open(admin, pattern)
  await fit.getByLabel('Время следующей примерки').fill('2031-05-01T15:00')
  await fit.getByRole('button', { name: 'Предложить время' }).click()
  await until(async () => (await meeting())?.status === 'proposed')
  assert.equal(await post(master, fitPath, { starts_at: '2031-05-03T10:00' }), 403)
  assert.equal(await status(master, 'confirm'), 403)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-03T10:00' }), 422)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-01T15:00' }), 302)
  await fit.getByRole('button', { name: 'Просит перенос' }).click()
  await fit.getByLabel('Пожелание клиентки').fill('Лучше в субботу утром')
  await fit.getByRole('button', { name: 'Записать запрос' }).click()
  await until(async () => (await meeting()).status === 'reschedule')
  let all = await queue(admin)
  assert.equal(all.find(o => o.id === plain.id).attention, 'reschedule')
  assert(all.findIndex(o => o.id === plain.id) < all.findIndex(o => !o.attention))
  await fit.getByRole('button', { name: 'Перенести' }).click()
  await fit.getByLabel('Новое время').fill('2031-05-03T11:00')
  await fit.getByRole('button', { name: 'Предложить новое время' }).click()
  await until(async () => (await meeting()).status === 'proposed')
  assert.equal(await status(admin, 'move', { starts_at: '2031-05-03T11:00' }), 302)
  assert.equal(await post(admin, fitPath + '/' + (await meeting()).id + '/status',
    { action: 'confirm', from: 'reschedule' }), 422)
  let fitting = await meeting()
  assert.deepEqual(fitting.history.map(h => [h.from, h.to, h.starts_at, h.note, h.author]), [
    [null, 'proposed', '2031-05-01 15:00', null, 'admin@atelier.test'],
    ['proposed', 'reschedule', '2031-05-01 15:00', 'Лучше в субботу утром', 'admin@atelier.test'],
    ['reschedule', 'proposed', '2031-05-03 11:00', null, 'admin@atelier.test'],
  ])
  await fit.getByRole('button', { name: 'Клиентка подтвердила' }).click()
  await until(async () => (await meeting()).status === 'confirmed')
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome', { decision: 'again', outcome: 'Рано' }), 422)

  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Примерка состоялась' }).click()
  await fit.getByLabel('Правки после примерки').fill('Талия −1 см, рукав −1,5 см')
  await fit.getByLabel(/Нужна ещё примерка/).check()
  await fit.getByRole('button', { name: 'Записать итог' }).click()
  await until(async () => (await meeting()).outcome !== null)
  let fitted = await byId(admin, plain.id)
  assert.equal(fitted.stage, 'fixes')
  assert.deepEqual(fitted.history.at(-1), { ...fitted.history.at(-1),
    from_stage: 'sewing', to_stage: 'fixes', revert: false, author: 'master@atelier.test' })
  assert.deepEqual([fitted.attention, fitted.can_meet, fitted.meetings[0].outcome_author],
    [null, true, 'master@atelier.test'])
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome', { decision: 'finish', outcome: 'Другое' }), 422)
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome',
    { decision: 'again', outcome: 'Талия −1 см, рукав −1,5 см' }), 302)

  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-08T12:00' }), 302)
  assert.equal(await status(admin, 'confirm'), 302)
  assert.equal(await status(master, 'noshow'), 302)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-09T12:00' }), 302)
  assert.equal(await status(admin, 'confirm'), 302)
  assert.equal(await status(master, 'held'), 302)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-12T12:00' }), 422)
  assert.equal((await byId(admin, plain.id)).attention, 'outcome')
  const last = await meeting()
  assert.deepEqual(last.decisions, ['again', 'finish'])
  assert.equal(await post(master, fitPath + '/' + last.id + '/outcome', { decision: 'finish', outcome: 'Посадка в порядке' }), 302)
  fitted = await byId(master, plain.id)
  assert.deepEqual(fitted.meetings.map(m => [m.status, m.n, m.decision]),
    [['held', 1, 'again'], ['noshow', null, null], ['held', 2, 'finish']])
  assert.equal(fitted.stage, 'finishing')

  const handPath = '/orders/' + plain.id + '/handover'
  assert.deepEqual(fitted.handover.marks, [])
  assert.equal(await post(master, handPath, { mark: 'issue' }), 422)
  assert.equal(await post(admin, '/orders/' + plain.id + '/stage', { from: 'finishing', to: 'ready' }), 302)
  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Выдано', exact: true }).click()
  await until(async () => (await byId(admin, plain.id)).handover.state === 'issued')
  fitted = await byId(admin, plain.id)
  assert.deepEqual([fitted.frozen, fitted.moves, fitted.undo, fitted.can_meet], [true, [], null, false])
  assert.deepEqual(fitted.handover.history.map(h => [h.field, h.from, h.to, h.author]),
    [['handover_state', null, 'issued', 'master@atelier.test']])
  assert.equal(await post(master, '/orders/' + plain.id + '/stage', { from: 'ready', to: 'fixes' }), 422)
  assert.equal(await post(admin, '/orders/' + plain.id + '/stage/undo', { change: 1 }), 422)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-20T12:00' }), 422)
  assert.equal(await post(admin, handPath + '/method', { method: 'delivery' }), 422)
  const issued = fitted.handover.undo.handover_state
  assert.equal(await post(master, handPath + '/undo', { field: 'handover_state', change: issued.id }), 403)
  assert.equal(await post(admin, handPath + '/undo', { field: 'handover_state', change: issued.id }), 302)
  assert.equal(await post(admin, handPath + '/undo', { field: 'handover_state', change: issued.id }), 302)
  fitted = await byId(admin, plain.id)
  assert.deepEqual([fitted.handover.state, fitted.frozen, fitted.moves], [null, false, ['fixes']])
  assert.equal(await post(admin, handPath, { mark: 'issue' }), 302)
  assert.equal(await post(admin, handPath, { mark: 'issue' }), 302)
  fitted = await byId(admin, plain.id)
  assert.deepEqual(fitted.handover.history.map(h => [h.to, h.revert]),
    [['issued', false], [null, true], ['issued', false]])
  all = await queue(admin)
  assert(all.findIndex(o => o.id === plain.id) > all.findIndex(o => o.id === initial.id))

  const repairPath = '/orders/' + initial.id + '/handover'
  const shipment = 'Служба-тест 0000-0000-42'
  let repair = await byId(admin, initial.id)
  assert.deepEqual([repair.handover.inbound, repair.handover.method, repair.handover.state], ['waiting', 'pickup', null])
  assert.equal(await post(master, repairPath, { mark: 'receive' }), 302)
  assert.equal(await post(master, repairPath, { mark: 'receive' }), 302)
  repair = await byId(admin, initial.id)
  assert.equal(await post(admin, repairPath + '/undo', { field: 'inbound_state', change: repair.handover.undo.inbound_state.id }), 302)
  assert.equal((await byId(admin, initial.id)).handover.inbound, 'waiting')
  assert.equal(await post(master, repairPath, { mark: 'receive' }), 302)
  assert.equal(await post(admin, '/orders/' + plain.id + '/handover', { mark: 'receive' }), 422)
  assert.equal(await post(master, repairPath + '/method', { method: 'delivery' }), 403)
  assert.equal(await post(master, repairPath + '/shipment', { shipment }), 403)
  assert.equal(await post(admin, repairPath + '/shipment', { shipment }), 422)
  fit = await open(admin, garment)
  await fit.getByLabel('Способ получения').selectOption('delivery')
  await until(async () => (await byId(admin, initial.id)).handover.method === 'delivery')
  await fit.getByLabel(/Отправление/).fill(shipment)
  await fit.getByRole('button', { name: 'Сохранить' }).click()
  await until(async () => (await byId(admin, initial.id)).handover.shipment === shipment)
  assert.equal((await byId(admin, initial.id)).handover.state, null)
  assert.equal(await post(admin, repairPath, { mark: 'send' }), 422)
  assert.equal(await post(admin, '/orders/' + initial.id + '/stage', { from: 'fixes', to: 'ready' }), 302)
  assert.equal(await post(master, repairPath, { mark: 'send' }), 403)
  assert.equal(await post(master, repairPath, { mark: 'issue' }), 422)
  fit = await open(admin, garment)
  await fit.getByText('выдачу это не блокирует').waitFor()
  await fit.getByRole('button', { name: 'Передано в доставку' }).click()
  await until(async () => (await byId(admin, initial.id)).handover.state === 'sent')
  assert.equal(await post(admin, repairPath + '/method', { method: 'pickup' }), 422)
  assert.equal(await post(master, repairPath, { mark: 'deliver' }), 403)
  await fit.getByRole('button', { name: 'Доставлено' }).click()
  await until(async () => (await byId(admin, initial.id)).handover.state === 'delivered')
  repair = await byId(admin, initial.id)
  assert.deepEqual(repair.handover.history.map(h => [h.field, h.to, h.revert]), [
    ['inbound_state', 'received', false], ['inbound_state', 'waiting', true], ['inbound_state', 'received', false],
    ['handover_method', 'delivery', false], ['shipment', shipment, false],
    ['handover_state', 'sent', false], ['handover_state', 'delivered', false],
  ])
  assert.deepEqual([repair.balance, repair.payments.length, repair.stage], [1000001, 2, 'ready'])
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const seen = await byId(master, initial.id)
  assert(!('shipment' in seen.handover))
  assert(seen.handover.history.every(h => h.field !== 'shipment'))
  assert.deepEqual(seen.handover.undo, { handover_state: null, inbound_state: null })
  await open(master, garment)
  await open(master, pattern)
  assert(await master.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert(await master.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.ATELIER_SCREENSHOT) {
    await master.screenshot({ path: process.env.ATELIER_SCREENSHOT, fullPage: true })
  }
  // #7: заявка с формы гостем — файлы, UTM, согласия; дубли, спам, права на вложения, заказ из заявки.
  const guest = await browser.newPage({ viewport: { width: 360, height: 800 } })
  guest.setDefaultTimeout(6500)
  guest.on('pageerror', console.error)
  await guest.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
  await guest.goto(base + '/zayavka?utm_source=test-ads&utm_campaign=spring')
  assert(guest.url().startsWith(base + '/zayavka'))
  const wanted = 'Заявочное платье ' + randomUUID().slice(0, 8)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')
  await guest.getByLabel('Что нужно сделать').selectOption('custom')
  await guest.getByLabel('Изделие', { exact: true }).fill(wanted)
  await guest.getByLabel('Имя и фамилия').fill('Вера Заявкина')
  await guest.getByLabel('Телефон').fill('+7 000 000-00-07')
  await guest.getByLabel('Когда нужно изделие').fill('2031-06-01')
  await guest.getByLabel('Пожелания').fill('Длина миди')
  await guest.getByLabel('Ссылка на пример').fill('https://example.test/look')
  const picker = guest.getByLabel('Фото или эскизы')
  await picker.setInputFiles([{ name: 'эскиз.png', mimeType: 'image/png', buffer: png },
    { name: 'мерки.pdf', mimeType: 'application/pdf', buffer: pdf }])
  await picker.setInputFiles([{ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }])
  await guest.getByText('подходят только JPG').waitFor()
  await guest.getByLabel('Откуда вы о нас узнали').selectOption('telegram')
  await guest.getByText('Даю согласие на обработку').click()
  assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.waitForTimeout(3100)
  await guest.getByRole('button', { name: 'Отправить заявку' }).click()
  const thanks = await guest.getByRole('heading', { name: /Заявка № \d+ принята/ }).textContent()
  const requestId = Number(thanks.match(/\d+/)[0])

  const apply = async (fields = {}, files = [], wait = true, uuid) => {
    const props = (await (await guest.request.get(base + '/zayavka', { headers: { 'X-Inertia': 'true' } })).json()).props
    if (wait) await guest.waitForTimeout(3100)
    const token = (await guest.context().cookies()).find(c => c.name === 'vovsuda_atelier_xsrf_testing')
    const multipart = { uuid: uuid ?? props.uuid, started: props.started, service: 'repair', customer: 'Тест Прямая',
      phone: '+70000000098', garment: 'Прямая заявка', consent_pd: '1', ...fields }
    files.forEach((file, i) => { multipart[`files[${i}]`] = file })
    const response = await guest.request.post(base + '/zayavka', { multipart, maxRedirects: 0,
      headers: { Accept: 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(token.value) } })
    return [response.status(), multipart.uuid]
  }
  const direct = 'Прямая заявка ' + randomUUID().slice(0, 8)
  const [created, key] = await apply({ garment: direct })
  assert.equal(created, 302)
  assert.equal((await apply({ garment: direct }, [], false, key))[0], 302)
  const fake = { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('<?php echo 1;') }
  assert.equal((await apply({ garment: direct + ' файл' }, [fake], false))[0], 422)
  const six = Array.from({ length: 6 }, (_, i) => ({ name: i + '.png', mimeType: 'image/png', buffer: png }))
  assert.equal((await apply({ garment: direct + ' шесть' }, six, false))[0], 422)
  assert.equal((await apply({ garment: direct + ' без согласия', consent_pd: '0' }, [], false))[0], 422)
  assert.equal((await apply({ garment: direct + ' ловушка', website: 'https://spam.test' }, [], false))[0], 302)
  assert.equal((await apply({ garment: direct + ' быстро' }, [], false))[0], 302)

  const requestsOf = async () => (await (await admin.request.get(base, { headers: { 'X-Inertia': 'true' } })).json()).props.requests
  let requests = await requestsOf()
  const sent = requests.find(r => r.id === requestId)
  assert.deepEqual([sent.garment, sent.service, sent.status, sent.heard_from, sent.desired_date.slice(0, 10), sent.utm],
    [wanted, 'custom', 'new', 'telegram', '2031-06-01', { source: 'test-ads', campaign: 'spring' }])
  assert.deepEqual(sent.files.map(f => [f.name, f.image]), [['эскиз.png', true], ['мерки.pdf', false]])
  assert(sent.consent_pd_at && sent.consent_pd_version && sent.consent_marketing_at === null)
  assert.equal(requests.filter(r => r.garment === direct).length, 1)
  assert(!requests.some(r => r.garment.startsWith(direct + ' ')))
  const directRequest = requests.find(r => r.garment === direct)

  // Вложения: гостю — вход, мастеру до заказа — 403, администратору — файл с защитными заголовками.
  assert(!('requests' in (await (await master.request.get(base, { headers: { 'X-Inertia': 'true' } })).json()).props))
  assert.equal((await guest.request.get(base + sent.files[0].url.slice('/atelier'.length), { maxRedirects: 0 })).status(), 302)
  assert.equal((await master.request.get(base + sent.files[0].url.slice('/atelier'.length))).status(), 403)
  const image = await admin.request.get(base + sent.files[0].url.slice('/atelier'.length))
  assert.deepEqual([image.status(), image.headers()['content-type'], image.headers()['x-content-type-options']],
    [200, 'image/png', 'nosniff'])
  assert.deepEqual(await image.body(), png)
  assert.match((await admin.request.get(base + sent.files[1].url.slice('/atelier'.length))).headers()['content-disposition'], /^attachment/)
  assert.equal(await post(master, `/requests/${directRequest.id}/status`, { from: 'new', to: 'closed' }), 403)
  assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'new', to: 'closed' }), 302)
  assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'new', to: 'closed' }), 302)
  assert.equal((await requestsOf()).find(r => r.id === directRequest.id).status, 'closed')
  assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'closed', to: 'new' }), 302)

  // Заказ из заявки в интерфейсе администратора: поля переносятся, вложения видит мастер.
  await admin.getByText('Обновить').click()
  const requestCard = admin.locator('details.request', { has: admin.getByText(wanted, { exact: true }) })
  await requestCard.locator('summary').click()
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await requestCard.getByRole('button', { name: 'Создать заказ' }).click()
  assert.deepEqual([await admin.getByLabel('Изделие').inputValue(), await admin.getByLabel('Дата выдачи').inputValue()],
    [wanted, '2031-06-01'])
  await admin.getByLabel('Стоимость').fill('5000')
  await admin.locator('form.create').getByRole('button', { name: 'Создать заказ' }).click()
  await admin.getByRole('heading', { name: 'Очередь' }).waitFor()
  requests = await requestsOf()
  assert(!requests.some(r => r.id === requestId))
  const made = (await queue(master)).find(o => o.garment === wanted)
  assert.deepEqual([made.attachments.length, made.reference, made.service], [2, 'https://example.test/look', 'custom'])
  assert.equal((await master.request.get(base + made.attachments[0].url.slice('/atelier'.length))).status(), 200)
  assert.equal(await post(admin, '/orders', { customer: 'Т', phone: '+70000000000', garment: 'Дубль', service: 'repair',
    due: '2031-06-01', price: '1', deposit: '0', request_id: requestId }), 422)
  await guest.close()
  const orders = await queue(master)
  assert(orders.some(o => o.id === initial.id))
  for (const order of orders) {
    assert.deepEqual(Object.keys(order).sort(),
      ['attachments','attention','can_meet','customer','due','frozen','garment','handover','history','id','meetings','moves',
        'notes','phone','reference','service','stage','undo'])
  }
  const html = await (await master.request.get(base)).text()
  assert(!/price|deposit|payments|balance|shipment|1300051|0000-0000-42/.test(html))
  assert.equal(await post(master, path, { amount: '10', uuid: randomUUID() }), 403)
  assert.equal(await post(master, '/orders', { role: 'admin' }), 403)
  assert.equal((await find()).history.length, 9)
  assert.equal((await master.request.post(base + '/orders')).status(), 419)
  // #6: сотрудники — приглашение, права при прямых запросах, роль, блокировка, новый пароль, сессии.
  const fresh = async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } })
    page.setDefaultTimeout(6500)
    page.on('pageerror', console.error)
    await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
    return page
  }
  const refused = async (email, password) => {
    const page = await fresh()
    await page.goto(base + '/login')
    await page.getByLabel('Почта').fill(email)
    await page.getByLabel('Пароль').fill(password)
    await page.getByText('Войти').click()
    await page.getByText('Проверьте почту и пароль').waitFor()
    await page.context().close()
  }
  const staffProps = async page => {
    const response = await page.request.get(base + '/staff', { headers: { 'X-Inertia': 'true' } })
    assert.equal(response.status(), 200)
    return (await response.json()).props
  }
  const statusOf = async page => (await page.request.get(base, { maxRedirects: 0 })).status()
  const setPassword = async (page, url, password, button) => {
    await page.goto(url)
    await page.getByLabel('Пароль, не короче 10 символов').fill(password)
    await page.getByLabel('Пароль ещё раз').fill(password)
    await page.getByRole('button', { name: button }).click()
    await page.getByRole('heading', { name: 'Очередь' }).waitFor()
  }
  const newcomer = 'master-' + randomUUID().slice(0, 8) + '@example.test'
  assert.equal((await master.request.get(base + '/staff', { headers: { 'X-Inertia': 'true' } })).status(), 403)
  assert.equal((await master.request.get(base + '/staff')).status(), 403)
  assert.equal(await post(master, '/staff', { name: 'Чужая', email: 'x' + newcomer, role: 'admin' }), 403)
  assert.equal(await master.getByRole('link', { name: 'Сотрудники' }).count(), 0)

  await admin.getByRole('link', { name: 'Сотрудники' }).click()
  await admin.getByRole('button', { name: '+ Пригласить' }).click()
  await admin.getByLabel('Имя', { exact: true }).fill('Новая Мастерова')
  await admin.getByLabel('Почта', { exact: true }).fill(newcomer.toUpperCase())
  await admin.getByLabel('Роль').selectOption('master')
  await admin.getByRole('button', { name: 'Пригласить', exact: true }).click()
  const invite = await admin.getByLabel('Ссылка для сотрудника').inputValue()
  assert.match(invite, /^http:\/\/127\.0\.0\.1:\d+\/atelier\/invite\/[A-Za-z0-9]{48}$/)
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  let staff = (await staffProps(admin)).staff
  const hire = staff.find(e => e.email === newcomer)
  const self = staff.find(e => e.self)
  assert.deepEqual([hire.state, hire.role, hire.name, self.role], ['invited', 'master', 'Новая Мастерова', 'admin'])
  assert(!JSON.stringify(staff).includes(invite.split('/').at(-1)))
  for (const target of [hire.id, self.id]) {
    for (const action of ['block', 'unblock', 'link']) assert.equal(await post(master, `/staff/${target}/${action}`, {}), 403)
    assert.equal(await post(master, `/staff/${target}/role`, { role: 'admin' }), 403)
  }
  assert.equal(await post(admin, '/staff', { name: 'Дубль', email: newcomer, role: 'master' }), 422)
  assert.equal(await post(admin, '/staff', { name: 'Роль', email: 'y' + newcomer, role: 'owner' }), 422)
  assert.equal(await post(admin, `/staff/${self.id}/block`, {}), 422)
  assert.equal(await post(admin, `/staff/${self.id}/role`, { role: 'master' }), 422)
  await refused(newcomer, 'hire-pass-01')

  const hirePage = await fresh()
  await hirePage.goto(invite)
  await hirePage.getByText('Новая Мастерова · Мастер').waitFor()
  await setPassword(hirePage, invite, 'hire-pass-01', 'Задать пароль и войти')
  await hirePage.getByText('Новая Мастерова · Мастер').waitFor()
  assert.equal(await hirePage.getByRole('link', { name: 'Сотрудники' }).count(), 0)
  assert((await queue(hirePage)).every(o => !('price' in o) && !('payments' in o)))
  assert(await hirePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const reused = await fresh()
  await reused.goto(invite)
  await reused.getByText('Ссылка недействительна').waitFor()
  await reused.context().close()

  // Роль меняется сразу, без повторного входа.
  assert.equal(await post(admin, `/staff/${hire.id}/role`, { role: 'admin' }), 302)
  assert('price' in (await queue(hirePage))[0])
  assert.equal(await post(admin, `/staff/${hire.id}/role`, { role: 'master' }), 302)
  assert.equal(await post(admin, `/staff/${hire.id}/role`, { role: 'master' }), 302)
  assert(!('price' in (await queue(hirePage))[0]))

  // Блокировка завершает обе сессии сотрудника, включая ту, что не делала запросов, и не возвращает их после разблокировки.
  const other = await fresh()
  await other.goto(base + '/login')
  await other.getByLabel('Почта').fill(newcomer)
  await other.getByLabel('Пароль').fill('hire-pass-01')
  await other.getByText('Войти').click()
  await other.getByRole('heading', { name: 'Очередь' }).waitFor()
  await admin.reload()
  const hireCard = admin.locator('details', { has: admin.getByText(newcomer + '', { exact: true }) })
  await hireCard.locator('summary').click()
  await hireCard.getByRole('button', { name: 'Заблокировать' }).click()
  await hireCard.getByText('Разблокировать').waitFor()
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await statusOf(hirePage), 302)
  assert.equal(await post(hirePage, '/orders/' + plain.id + '/handover', { mark: 'issue' }), 401)
  await refused(newcomer, 'hire-pass-01')
  assert.equal(await post(admin, `/staff/${hire.id}/link`, {}), 422)
  assert.equal(await post(admin, `/staff/${hire.id}/unblock`, {}), 302)
  assert.equal(await statusOf(other), 302)
  await other.goto(base + '/login')
  await other.getByLabel('Почта').fill(newcomer)
  await other.getByLabel('Пароль').fill('hire-pass-01')
  await other.getByText('Войти').click()
  await other.getByRole('heading', { name: 'Очередь' }).waitFor()

  // Ссылка для нового пароля: прежний пароль и сессии на других устройствах перестают действовать.
  assert.equal(await post(admin, `/staff/${hire.id}/link`, {}), 302)
  const { link } = await staffProps(admin)
  assert.deepEqual([link.email, link.reset], [newcomer, true])
  assert.equal(await post(admin, `/staff/${hire.id}/link`, {}), 302)
  const { link: second } = await staffProps(admin)
  const stale = await fresh()
  await stale.goto(link.url)
  await stale.getByText('Ссылка недействительна').waitFor()
  await setPassword(stale, second.url, 'hire-pass-02', 'Сохранить и войти')
  assert.equal(await statusOf(other), 302)
  assert.equal(await statusOf(stale), 200)
  await refused(newcomer, 'hire-pass-01')
  staff = (await staffProps(admin)).staff
  assert.deepEqual(staff.find(e => e.id === hire.id).history.map(h => [h.action, h.to, h.author]), [
    ['invite', 'master', 'admin@atelier.test'], ['activate', null, newcomer],
    ['role', 'admin', 'admin@atelier.test'], ['role', 'master', 'admin@atelier.test'],
    ['block', null, 'admin@atelier.test'], ['unblock', null, 'admin@atelier.test'],
    ['password_link', null, 'admin@atelier.test'], ['password_link', null, 'admin@atelier.test'],
    ['password', null, newcomer],
  ])
  assert.equal(staff.find(e => e.id === hire.id).state, 'active')
  assert(staff.every(e => !('password' in e) && !('invite_token' in e)))
  for (const page of [hirePage, other, stale]) await page.context().close()

  // Выход завершает сессию на сервере: прежняя cookie не действует, сессия мастера не затронута.
  const adminCookies = await admin.context().cookies()
  await admin.getByText('Выйти').click()
  await admin.getByText('Вход в ателье').waitFor()
  assert.equal((await admin.request.get(base, { maxRedirects: 0 })).status(), 302)
  const replay = await browser.newContext()
  await replay.addCookies(adminCookies)
  assert.equal((await replay.request.get(base, { maxRedirects: 0 })).status(), 302)
  await replay.close()
  assert((await queue(master)).length > 0)
  assert.deepEqual(readFileSync('database/demo.sqlite'), demo)
  console.log('OK: health check, admin create, service, stage transitions, repair skips, undo, master stage moves, history, two receipts, replay, validation, fittings with reschedule, outcome, no-show, pickup, delivery, inbound repair, freeze, master mobile queue, HTML/JSON, 403, CSRF, staff invite, role, block, password link, sessions, logout replay, request form with files, UTM, consents, duplicates, spam, file rights, order from request, demo DB unchanged')
} finally {
  await browser?.close()
  server.kill()
}
