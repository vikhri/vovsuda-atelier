import { chromium } from 'playwright'
import { execFile, spawn, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { startCrm } from './crm.mjs'
import { startKassa } from './yookassa.mjs'

const crm = await startCrm()
const kassa = await startKassa()
const env = { ...process.env, APP_ENV: 'testing', ATELIER_TEST_CRM: crm.url, ATELIER_TEST_YOOKASSA: kassa.url, DB_CONNECTION: 'mysql',
  DB_URL: 'mysql://invalid.invalid/ignored', DB_DATABASE: 'ignored' }
const demo = readFileSync('database/demo.sqlite')
execFileSync('php', ['setup.php'], { env, stdio: 'inherit' })
// Счётчики попыток (вход, заявки, коды) живут в файловом кеше: каждый прогон начинается с чистых.
execFileSync('php', ['artisan', 'cache:clear', '--quiet'], { env, stdio: 'inherit' })
const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const host = '127.0.0.1:' + socket.address().port
await new Promise(resolve => socket.close(resolve))
let base = 'http://' + host + '/atelier'
// Лимиты загрузки как на стенде: 5 файлов по 10 МБ.
const server = spawn('php', ['-d', 'upload_max_filesize=10M', '-d', 'post_max_size=60M', '-S', host, '-t', 'public', 'public/index.php'], { env })
server.stderr.on('data', data => {
  if (!/Accepted|Closing|\[200\]/.test(data)) console.error(data.toString())
})
let browser, receiptServer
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
    await page.goto(base + '/orders')
    assert.equal(page.url(), base + '/login')
    await page.getByLabel('Почта').fill(role + '@atelier.test')
    await page.getByLabel('Пароль').fill('demo-' + role)
    await page.getByText('Войти').click()
    await page.getByRole('heading', { name: 'Заказы' }).waitFor()
    const cookies = await page.context().cookies()
    assert(cookies.some(c => c.name === 'vovsuda_atelier_testing' && c.path === '/atelier'))
    assert(cookies.some(c => c.name === 'vovsuda_atelier_xsrf_testing' && c.path === '/atelier'))
    assert(!cookies.some(c => c.name === 'XSRF-TOKEN'))
    return page
  }
  const queue = async page => {
    const response = await page.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })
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
  const fresh = async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } })
    page.setDefaultTimeout(6500)
    page.on('pageerror', console.error)
    await page.route('**/*', route => [base, kassa.site].some(url => route.request().url().startsWith(url))
      ? route.continue() : route.abort())
    return page
  }
  // Письма в тесте пишутся в журнал: код берём оттуда.
  const mailLog = 'storage/logs/mail-testing.log'
  const mails = email => (existsSync(mailLog) ? readFileSync(mailLog, 'utf8') : '')
    .split(/^(?=\[\d{4}-\d\d-\d\d )/m).filter(entry => entry.includes('To: ' + email))
  const qp = text => {
    const bytes = []
    text = text.replace(/=\r?\n/g, '')
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '=' && /^[0-9A-F]{2}$/.test(text.slice(i + 1, i + 3))) { bytes.push(parseInt(text.slice(i + 1, i + 3), 16)); i += 2 }
      else bytes.push(...Buffer.from(text[i]))
    }
    return Buffer.from(bytes).toString('utf8')
  }
  const codeOf = async (email, count) => {
    for (let i = 0; i < 50; i++) {
      const list = mails(email)
      if (list.length >= count) return qp(list[count - 1]).match(/кабинет ателье VOVSUDA: (\d{6})/)[1]
      await admin.waitForTimeout(100)
    }
    throw new Error('Нет письма для ' + email)
  }
  const wrong = code => String((Number(code) + 1) % 1e6).padStart(6, '0')
  const cabinet = async page => {
    const response = await page.request.get(base + '/kabinet', { headers: { 'X-Inertia': 'true' }, maxRedirects: 0 })
    return response.status() === 200 ? (await response.json()).props : response.status()
  }
  const askCode = async (page, email) => {
    await page.goto(base + '/kabinet')
    assert.equal(page.url(), base + '/kabinet/vhod')
    await page.getByLabel('Почта').fill(email)
    await page.getByRole('button', { name: 'Получить код' }).click()
    await page.getByLabel('Код из письма').waitFor()
  }
  const signIn = async (page, email) => {
    await askCode(page, email)
    await page.getByLabel('Код из письма').fill(await codeOf(email, 1))
    await page.getByRole('button', { name: 'Войти' }).click()
    await page.getByRole('button', { name: 'Выйти' }).waitFor()
  }
  const billing = async id => (await queue(admin)).find(o => o.id === id).billing
  /** Выставить счёт, который предлагает карточка. */
  const bill = async (id, delivery = '0') => {
    const { offer } = await billing(id)
    return post(admin, '/orders/' + id + '/invoices', { kind: offer.kind, work: offer.work, delivery })
  }
  const webhook = async (object, event = 'payment.succeeded') => (await fetch(base + '/yookassa', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'notification', event, object }) })).status
  const payerMail = 'platit-' + randomUUID().slice(0, 8) + '@example.test'
  const payer = await fresh()
  /** Переводы администратора подряд. */
  const go = async (id, ...stages) => {
    for (const to of stages) assert.equal(await post(admin, '/orders/' + id + '/stage', { from: (await byId(admin, id)).stage, to }), 302, to)
  }
  /**
   * Счёт и оплата без экрана: на время оплаты заказ получает почту плательщицы.
   * Готовый заказ сначала встаёт в «Ожидает финальной оплаты». Отозванный счёт выставляется заново.
   */
  const settle = async (id, delivery) => {
    const { email, stage } = await byId(admin, id)
    assert.equal(await post(admin, '/orders/' + id + '/email', { email: payerMail }), 302)
    if (stage === 'ready') assert.equal(await post(admin, '/orders/' + id + '/stage', { from: 'ready', to: 'payment', delivery }), 302)
    if (!(await billing(id)).invoice) assert.equal(await bill(id, delivery), 302)
    const { invoice } = await billing(id)
    assert.equal(await post(payer, '/kabinet/orders/' + id + '/pay', { invoice: invoice.id, terms: true }), 302)
    kassa.finish(kassa.payments.at(-1))
    assert.equal(await webhook({ id: kassa.payments.at(-1).id }), 200)
    assert.equal((await billing(id)).invoice, null)
    assert.equal(await post(admin, '/orders/' + id + '/email', { email }), 302)
  }
  const until = async check => {
    for (let i = 0; i < 60; i++) { if (await check()) return; await admin.waitForTimeout(100) }
    throw new Error('Условие не выполнилось: ' + check)
  }
  /** Страница сотрудника с настоящей кириллицей: в HTML она приходит как \u0416, и поиск по русскому тексту ничего бы не нашёл. */
  const source = async (page, path) => (await (await page.request.get(base + path)).text())
    .replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
  /** Запись в карточке: у блока и поля одно название. */
  const note = (page, name) => page.locator('.acard').getByRole('textbox', { name, exact: true })
  const HAND = 'Согласовано, передать в работу'
  const byId = async (page, id) => (await queue(page)).find(o => o.id === id)
  /** Карточка заказа по его адресу. */
  const open = async (page, title) => {
    const { id } = (await queue(page)).find(o => o.garment === title)
    await page.goto(base + '/orders/' + id)
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    return page.locator('.acard')
  }
  const tag = randomUUID().slice(0, 8)
  /** Слово из переписки сотрудников: у клиента, в письмах и в RetailCRM его быть не должно. */
  const inner = 'inner-' + tag
  /** Фильтр списка на телефоне. */
  const filter = async (page, name) => {
    await page.locator('.pick-stage').click()
    await page.getByRole('menuitemradio', { name }).click()
  }
  /** Дата и время примерки: два своих поля, от языка браузера они не зависят. */
  const fillWhen = async (scope, name, date, time) => {
    const box = scope.getByRole('group', { name })
    await box.getByLabel('Дата', { exact: true }).fill(date)
    await box.getByLabel('Время', { exact: true }).fill(time)
  }
  const crmless = async name => {
    const garment = name + ' ' + tag
    assert.equal(await post(admin, '/orders', { customer: 'Тест Отменова', phone: '+70000000012', email: payerMail, garment,
      service: 'repair', due: '2031-07-01', price: '1000', deposit: '0' }), 302)
    const { id } = (await queue(admin)).find(o => o.garment === garment)
    await go(id, 'ready')
    return id
  }
  const notify = async (at, extra = {}) => (await promisify(execFile)('php', ['artisan', 'atelier:notify', '--limit=5000',
    ...(at ? ['--at=' + at.toISOString()] : [])], { env: { ...env, ...extra } })).stdout
  const later = (minutes = 11) => new Date(Date.now() + minutes * 60000)
  // ATELIER_PART запускает одну часть: main, request, staff, board, cabinet, apply, crm, notices, bell или receipts. Без неё идут все подряд.
  const part = name => !process.env.ATELIER_PART || process.env.ATELIER_PART === name
  if (!part('main')) {
    await crmless('Вход')
    await signIn(payer, payerMail)
  }

  if (part('main')) {
  const garment = 'Тестовое пальто ' + randomUUID().slice(0, 8)
  await admin.getByRole('link', { name: 'Новый заказ' }).click()
  // Первый этап сам встаёт на половину цены, у ремонта этапов нет.
  await admin.getByLabel('Стоимость').fill('34000')
  assert.equal(await admin.getByLabel('Первый этап').inputValue(), '17000')
  await admin.getByLabel('Услуга').selectOption('repair')
  assert.equal(await admin.getByLabel('Первый этап').count(), 0)
  for (const [field, value] of Object.entries({
    'Имя и фамилия': 'Тест Примерова', 'Телефон': '+70000000000',
    'Изделие': garment, 'Срок': '2031-05-14', 'Стоимость': '13000,51', 'Почта': payerMail,
  })) await admin.getByLabel(field).fill(value)
  await note(admin, 'Комментарий мастеру').fill('Проверить рукав')
  await note(admin, 'Заметки по заказу').fill('Уступили в цене ' + tag)
  assert.equal(await admin.getByLabel('Срок').inputValue(), '14.05.2031')
  await admin.getByRole('button', { name: HAND }).click()
  await admin.locator('.acard .nowbox-title', { hasText: 'Ждём вещь от клиента' }).waitFor()
  const find = async () => (await queue(admin)).find(o => o.garment === garment)
  const initial = await find()
  assert.deepEqual([initial.billing.price, initial.billing.deposit, initial.billing.balance, initial.billing.staged],
    [1300051, 0, 1300051, false])
  await admin.waitForURL(base + '/orders/' + initial.id)
  assert.deepEqual(initial.billing.payments, [])
  assert.equal(initial.service, 'repair')
  assert.equal(initial.stage, 'work')
  assert.deepEqual(initial.history.map(h => [h.from_stage, h.to_stage, h.author]),
    [[null, 'work', 'admin@atelier.test']])
  assert.deepEqual([initial.notes, initial.admin_notes], ['Проверить рукав', 'Уступили в цене ' + tag])
  assert.equal(await post(admin, '/orders', {
    ...initial, price: '100', deposit: '0', service: 'tailoring',
  }), 422)
  assert.equal(await post(admin, '/orders', {
    ...initial, service: 'pattern', price: '100', deposit: '100',
  }), 422)
  // Ручной отметки об оплате нет, счёт за ремонт — только в «Ожидает финальной оплаты».
  const path = '/orders/' + initial.id + '/invoices'
  assert.equal(await post(admin, '/orders/' + initial.id + '/payments', { uuid: randomUUID(), amount: '100' }), 404)
  assert.match(initial.billing.offer.reason, /Счёт на всю стоимость уйдёт сам в стадии «Ожидает финальной оплаты»/)
  assert.equal(await post(admin, path, { kind: 'full', work: 1300051, delivery: '0' }), 422)
  await signIn(payer, payerMail)
  assert.equal((await find()).stage, 'work')
  const stagePath = '/orders/' + initial.id + '/stage'
  /** Смена стадии в карточке: выбор из списка. */
  const moveTo = async (page, title, count) => {
    await page.locator('.acard').getByRole('combobox', { name: 'Стадия' }).selectOption({ label: title })
    await page.waitForFunction(n => document.querySelectorAll('.story li').length === n, count)
  }
  await moveTo(admin, 'Ожидается примерка', 2)
  for (const [data, expected] of [
    [{ from: 'fitting', to: 'prepay' }, 422], [{ from: 'work', to: 'ready' }, 422],
    [{ from: 'fitting', to: 'issued' }, 422], [{ from: 'fitting', to: 'sewing' }, 422], [{ from: 'work', to: 'fitting' }, 302],
    [{ from: 'fitting', to: 'work' }, 302], [{ from: 'work', to: 'agreed' }, 422], [{ from: 'work', to: 'ready' }, 302],
  ]) assert.equal(await post(admin, stagePath, data), expected, JSON.stringify(data))
  const staged = await find()
  assert.equal(staged.stage, 'ready')
  // Администратор переводит куда угодно, у ремонта нет только предоплаты.
  assert.deepEqual([staged.moves, Object.keys(staged.blocks)], [['talk', 'work', 'fitting', 'payment', 'done'], ['prepay']])
  assert.deepEqual(staged.history.map(h => h.to_stage), ['work', 'fitting', 'work', 'ready'])
  assert(staged.history.every(h => h.author === 'admin@atelier.test' && !h.revert
    && /^\d{4}-\d\d-\d\d \d\d:\d\d/.test(h.created_at)))
  assert.equal(staged.billing.balance, 1300051)
  assert.match(staged.billing.offer.reason, /уйдёт сам/)

  const pattern = garment + ' по лекалам'
  assert.equal(await post(admin, '/orders', {
    ...initial, garment: pattern, price: '100', deposit: '50', service: 'pattern', email: 'x-' + payerMail,
  }), 302)
  const plain = (await queue(admin)).find(o => o.garment === pattern)
  // Пошив ждёт предоплаты: счёт на первый этап ушёл сам, начать без неё может только администратор, примерки пока нет.
  assert.deepEqual([plain.stage, plain.moves, plain.can_meet, plain.unprepaid], ['prepay', ['talk', 'work', 'fitting', 'ready', 'payment', 'done'], false, false])
  assert.deepEqual([plain.billing.invoice.kind, plain.billing.invoice.amount, plain.billing.offer], ['stage1', 5000, null])
  assert.deepEqual((await byId(master, plain.id)).moves, [])
  const plainStage = '/orders/' + plain.id + '/stage'
  assert.equal(await post(master, plainStage, { from: 'prepay', to: 'work' }), 422)
  assert.equal(await post(admin, '/orders/' + plain.id + '/meetings', { starts_at: '2031-05-01T15:00' }), 422)
  // Предоплата пришла: заказ сам встал в работу.
  await settle(plain.id)
  const started = await byId(admin, plain.id)
  assert.deepEqual([started.stage, started.moves, started.unprepaid], ['work', ['talk', 'fitting', 'ready', 'payment', 'done'], false])
  assert.equal(started.blocks.prepay, 'Предоплата уже получена')
  assert.deepEqual(started.history.map(h => [h.from_stage, h.to_stage, h.author]),
    [[null, 'prepay', 'admin@atelier.test'], ['prepay', 'work', 'программа']])
  // Сдать пошив без единой примерки может только администратор.
  assert.deepEqual((await byId(master, plain.id)).moves, ['fitting'])
  assert.equal(await post(master, plainStage, { from: 'work', to: 'ready' }), 422)

  // Список на телефоне: фильтр по стадиям, поиск, карточка по своему адресу, «Назад» и кнопка «Заказы».
  await master.getByRole('button', { name: 'Обновить' }).click()
  const row = (page, order) => page.locator(`[data-card=order${order.id}]`)
  const title = (page, order) => row(page, order).getByRole('link', { name: order.garment, exact: true })
  await row(master, plain).waitFor()
  await master.locator('.pick-stage').click()
  assert.deepEqual((await master.getByRole('menuitemradio').allTextContents()).map(text => text.replace(/\d+/, '').trim()),
    ['Все стадии', 'Ожидает предоплаты', 'В работе', 'Ожидается примерка', 'Готово к выдаче', 'Ожидает финальной оплаты', 'Завершённые'])
  await master.keyboard.press('Escape')
  await filter(master, /^Готово к выдаче/)
  await row(master, initial).waitFor()
  assert.equal(await row(master, plain).count(), 0)
  await master.getByLabel('Поиск').fill('нет такого заказа')
  await master.getByText('ничего нет').waitFor()
  await master.getByRole('button', { name: 'Сбросить поиск' }).click()
  await master.getByLabel('Поиск').fill(String(initial.id))
  await title(master, initial).click()
  const masterCard = master.locator('.acard')
  await masterCard.getByRole('heading', { name: garment }).waitFor()
  assert.equal(master.url(), base + '/orders/' + initial.id)
  assert.equal(await master.locator('.adm-body').isVisible(), false)
  await master.goBack()
  await row(master, initial).waitFor()
  assert.equal(await masterCard.isVisible(), false)
  await master.goForward()
  await masterCard.getByRole('link', { name: 'Заказы' }).click()
  assert.equal(await master.getByLabel('Поиск').inputValue(), String(initial.id))
  await master.getByLabel('Поиск').fill('')
  await title(master, initial).click()
  assert.equal((await master.request.get(base + '/orders/999999')).status(), 404)
  for (const url of ['/orders/new', '/requests/1']) assert.equal((await master.request.get(base + url)).status(), 403)
  // Страницы ошибок оформлены и на русском; кнопка возвращает в свой раздел.
  for (const [url, title] of [['/orders/999999', 'Страница не найдена'], ['/staff', 'Этот раздел вам недоступен']]) {
    const page = await (await master.request.get(base + url)).text()
    assert(page.includes('<h1>' + title + '</h1>') && page.includes('href="/atelier/orders">К заказам'))
    assert(!/Not Found|Forbidden|другой почтой/.test(page))
  }
  await masterCard.getByText('Проверить рукав').waitFor()
  assert.equal(await masterCard.locator('select.stage').inputValue(), 'ready')
  // Мастер возвращает готовое в работу и обратно: ремонт сдаёт и без примерки.
  assert.equal(await post(master, stagePath, { from: 'ready', to: 'work' }), 302)
  await master.reload()
  await moveTo(master, 'Готово к выдаче', 6)
  await moveTo(master, 'В работе', 7)
  assert.equal(await masterCard.locator('select.stage').inputValue(), 'work')
  const reworked = await find()
  assert.equal(reworked.stage, 'work')
  assert.deepEqual(reworked.history.slice(4).map(h => [h.from_stage, h.to_stage, h.author]), [
    ['ready', 'work', 'master@atelier.test'], ['work', 'ready', 'master@atelier.test'], ['ready', 'work', 'master@atelier.test'],
  ])
  // Комментарий мастеру и заметки: правит администратор, заметок у мастера нет даже в данных страницы.
  const records = { notes: 'Рукав короче на 2 см', admin_notes: 'Только для администратора ' + tag }
  assert.equal(await post(master, '/orders/' + initial.id + '/notes', records), 403)
  await open(admin, garment)
  await note(admin, 'Заметки по заказу').fill(records.admin_notes)
  await note(admin, 'Комментарий мастеру').fill(records.notes)
  await note(admin, 'Комментарий мастеру').blur()
  await until(async () => (await find()).notes === records.notes && (await find()).admin_notes === records.admin_notes)
  await master.reload()
  await masterCard.getByText(records.notes).waitFor()
  assert((await source(admin, '/orders/' + initial.id)).includes(records.admin_notes))
  const masterPage = await source(master, '/orders/' + initial.id)
  assert(masterPage.includes(records.notes) && !/admin_notes|Только для администратора|Уступили в цене|Заметки по заказу/.test(masterPage))
  assert.equal(reworked.billing.balance, 1300051)
  // #4: примерки, итог, неявка, выдача, доставка и входящая вещь.
  const fitPath = '/orders/' + plain.id + '/meetings'
  const meeting = async () => (await byId(admin, plain.id)).meetings.at(-1)
  const status = async (page, action, extra = {}) => {
    const m = await meeting()
    return post(page, fitPath + '/' + m.id + '/status', { action, from: m.status, ...extra })
  }

  let fit = await open(admin, pattern)
  await fit.getByRole('button', { name: 'Назначить примерку' }).click()
  // Браузер английский, а подсказки, календарь и дата русские. Недописанное и несуществующее время на сервер не уходит.
  assert.equal(await admin.evaluate(() => navigator.language), 'en-US')
  const whenBox = fit.getByRole('group', { name: 'Время следующей примерки' })
  const clock = whenBox.getByLabel('Время', { exact: true })
  assert.deepEqual(await whenBox.locator('input').evaluateAll(list => list.map(el => [el.type, el.placeholder])), [['text', 'ДД.ММ.ГГГГ'], ['text', 'ЧЧ:ММ']])
  for (const [typed, shown, done] of [['1530', '15:30', '15:30'], ['930', '9:30', '09:30'], ['9', '9', '09:00'], ['15.30', '15:30', '15:30'], ['15305', '15:30', '15:30'], ['2561', '2:56', '02:56']]) {
    await clock.fill('')
    await clock.pressSequentially(typed)
    assert.equal(await clock.inputValue(), shown, typed)
    await clock.blur()
    assert.equal(await clock.inputValue(), done, typed)
  }
  let whenPosts = 0
  const countWhen = request => { if (request.method() === 'POST') whenPosts++ }
  admin.on('request', countWhen)
  for (const [date, time, wrong] of [['', '', 's-time'], ['31.02.2031', '15:00', 's-time'], ['01.05.2031', '', 's-time-time'], ['01.05.2031', '15:70', 's-time-time']]) {
    await fillWhen(fit, 'Время следующей примерки', date, time)
    await fit.getByRole('button', { name: 'Предложить время' }).click()
    await fit.getByText('Проверьте дату и время').waitFor()
    assert.equal(await admin.evaluate(() => document.activeElement.id), wrong)
  }
  admin.off('request', countWhen)
  assert.equal(whenPosts, 0)
  await fillWhen(fit, 'Время следующей примерки', '01.05.2031', '15:00')
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await fit.getByRole('button', { name: 'Предложить время' }).click()
  await until(async () => (await meeting())?.status === 'proposed')
  // Назначили примерку — заказ сам встал в «Ожидается примерка».
  const awaiting = await byId(admin, plain.id)
  assert.deepEqual([awaiting.stage, awaiting.history.at(-1).from_stage, awaiting.history.at(-1).author], ['fitting', 'work', 'admin@atelier.test'])
  // Вернули в работу и обратно: назначенное время сохраняется.
  await go(plain.id, 'work', 'fitting')
  assert.deepEqual([(await meeting()).status, (await meeting()).starts_at.slice(0, 16)], ['proposed', '2031-05-01 15:00'])
  for (const page of [master, admin]) assert.equal(await post(page, fitPath, { starts_at: '2031-05-03T10:00' }), 422)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-01T15:00' }), 302)
  await fit.getByRole('button', { name: 'Ещё действия с примеркой' }).click()
  await admin.getByRole('menuitem', { name: 'Клиент просит перенос' }).click()
  await fit.getByLabel('Пожелание клиента').fill('Лучше в субботу утром')
  await fit.getByRole('button', { name: 'Записать запрос' }).click()
  await until(async () => (await meeting()).status === 'reschedule')
  let all = await queue(admin)
  assert.equal(all.find(o => o.id === plain.id).attention, 'reschedule')
  await admin.goto(base + '/orders')
  await filter(admin, /^Ожидается примерка/)
  await row(admin, plain).getByText('Просит перенос примерки').waitFor()
  assert.match(await admin.locator('.bcard').first().getAttribute('class'), /urgent/)
  await filter(admin, /^Все стадии/)
  assert(all.findIndex(o => o.id === plain.id) < all.findIndex(o => !o.attention))
  // Мастер назначает и переносит примерки наравне с администратором (#13).
  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Перенести' }).click()
  assert.equal(await fit.getByLabel('Дата', { exact: true }).inputValue(), '01.05.2031')
  assert.equal(await fit.getByLabel('Время', { exact: true }).inputValue(), '15:00')
  // Календарь примерки: русский, выбранный день попадает в поле.
  await fit.getByRole('button', { name: 'Выбрать дату в календаре' }).click()
  const masterCalendar = master.getByRole('dialog', { name: 'Выбор даты' })
  await masterCalendar.getByText('май 2031').waitFor()
  assert(!/[a-z]/i.test(await masterCalendar.innerText()))
  await masterCalendar.getByText('3', { exact: true }).click()
  await fit.getByLabel('Время', { exact: true }).fill('11:00')
  await fit.getByRole('button', { name: 'Предложить новое время' }).click()
  await until(async () => (await meeting()).status === 'proposed')
  assert.equal(await status(admin, 'move', { starts_at: '2031-05-03T11:00' }), 302)
  assert.equal(await post(admin, fitPath + '/' + (await meeting()).id + '/status',
    { action: 'confirm', from: 'reschedule' }), 422)
  let fitting = await meeting()
  assert.deepEqual(fitting.history.map(h => [h.from, h.to, h.starts_at, h.note, h.author]), [
    [null, 'proposed', '2031-05-01 15:00', null, 'admin@atelier.test'],
    ['proposed', 'reschedule', '2031-05-01 15:00', 'Лучше в субботу утром', 'admin@atelier.test'],
    ['reschedule', 'proposed', '2031-05-03 11:00', null, 'master@atelier.test'],
  ])
  await fit.getByRole('button', { name: 'Подтверждено клиентом' }).click()
  await until(async () => (await meeting()).status === 'confirmed')
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome', { decision: 'rework', outcome: 'Рано' }), 422)

  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Примерка состоялась' }).click()
  await fit.getByLabel('Правки после примерки').fill('Талия −1 см, рукав −1,5 см')
  await fit.getByLabel(/Вернуть в работу/).check()
  await fit.getByRole('button', { name: 'Записать итог' }).click()
  await fit.getByText('Внесите правки после примерки').waitFor()
  await until(async () => (await meeting()).outcome !== null)
  let fitted = await byId(admin, plain.id)
  assert.equal(fitted.stage, 'work')
  assert.deepEqual(fitted.history.at(-1), { ...fitted.history.at(-1),
    from_stage: 'fitting', to_stage: 'work', revert: false, author: 'master@atelier.test' })
  assert.deepEqual([fitted.attention, fitted.can_meet, fitted.meetings[0].outcome_author],
    [null, true, 'master@atelier.test'])
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome', { decision: 'done', outcome: 'Другое' }), 422)
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome',
    { decision: 'rework', outcome: 'Талия −1 см, рукав −1,5 см' }), 302)

  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Назначить примерку' }).click()
  await fillWhen(fit, 'Время следующей примерки', '08.05.2031', '12:00')
  await fit.getByRole('button', { name: 'Предложить время' }).click()
  await until(async () => (await meeting()).starts_at === '2031-05-08 12:00')
  assert.equal(await status(master, 'confirm'), 302)
  assert.equal(await status(master, 'noshow'), 302)
  // Неявка стадию не меняет, карточка просит новое время.
  assert.equal((await byId(admin, plain.id)).stage, 'fitting')
  fit = await open(master, pattern)
  await fit.getByText('Клиент не пришёл: назначьте новую примерку').waitFor()
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-09T12:00' }), 302)
  assert.equal(await status(admin, 'confirm'), 302)
  assert.equal(await status(master, 'held'), 302)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-12T12:00' }), 422)
  assert.equal((await byId(admin, plain.id)).attention, 'outcome')
  const last = await meeting()
  assert.deepEqual(last.decisions, ['rework', 'done'])
  // Без правок текст не нужен, а с возвратом в работу обязателен.
  assert.equal(await post(master, fitPath + '/' + last.id + '/outcome', { decision: 'rework' }), 422)
  assert.equal(await post(master, fitPath + '/' + last.id + '/outcome', { decision: 'done' }), 302)
  fitted = await byId(master, plain.id)
  assert.deepEqual(fitted.meetings.map(m => [m.status, m.n, m.decision]),
    [['held', 1, 'rework'], ['noshow', null, null], ['held', 2, 'done']])
  assert.deepEqual([fitted.stage, fitted.meetings[2].outcome, fitted.moves], ['ready', 'Без правок', ['work', 'fitting', 'payment']])

  const handPath = '/orders/' + plain.id + '/handover'
  assert.deepEqual(fitted.handover.marks, [])
  assert.equal(await post(master, handPath, { mark: 'issue' }), 422)
  // Клиент посмотрел изделие: мастер переводит в финальную оплату, счёт на остаток уходит сам.
  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Клиент всё проверил, выставить счёт' }).click()
  await until(async () => (await byId(admin, plain.id)).stage === 'payment')
  const finalBill = (await billing(plain.id)).invoice
  assert.deepEqual([finalBill.kind, finalBill.amount, (await billing(plain.id)).balance], ['stage2', 5000, 5000])
  // Нашли недочёт: неоплаченный счёт отзывается, оплаченное сохраняется. Снова готово — новый счёт.
  assert.equal(await post(master, plainStage, { from: 'payment', to: 'work' }), 302)
  assert.deepEqual([(await billing(plain.id)).invoice, (await billing(plain.id)).paid], [null, 5000])
  await go(plain.id, 'ready', 'payment')
  assert((await billing(plain.id)).invoice.id > finalBill.id)
  // Без полной оплаты изделие не выдаётся: мастер видит только «Ждём оплату».
  for (const page of [master, admin]) assert.equal(await post(page, handPath, { mark: 'issue' }), 422)
  fit = await open(master, pattern)
  await fit.getByText('Ждём оплату. Изделие отдаём').waitFor()
  assert.equal(await fit.getByRole('button', { name: 'Отметить выдачу клиенту' }).count(), 0)
  await settle(plain.id)
  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Отметить выдачу клиенту' }).click()
  await until(async () => (await byId(admin, plain.id)).handover.state === 'issued')
  fitted = await byId(admin, plain.id)
  assert.deepEqual([fitted.frozen, fitted.moves, fitted.can_meet, (await byId(master, plain.id)).moves], [true, ['talk', 'work', 'fitting', 'ready'], false, []])
  assert.deepEqual(fitted.handover.history.map(h => [h.field, h.from, h.to, h.author]),
    [['handover_state', null, 'issued', 'master@atelier.test']])
  assert.equal(await post(master, plainStage, { from: 'payment', to: 'work' }), 422)
  assert.equal(await post(admin, fitPath, { starts_at: '2031-05-20T12:00' }), 422)
  assert.equal(await post(admin, handPath + '/method', { method: 'delivery' }), 422)
  const issued = fitted.handover.undo.handover_state
  assert.equal(await post(master, handPath + '/undo', { field: 'handover_state', change: issued.id }), 403)
  assert.equal(await post(admin, handPath + '/undo', { field: 'handover_state', change: issued.id }), 302)
  assert.equal(await post(admin, handPath + '/undo', { field: 'handover_state', change: issued.id }), 302)
  fitted = await byId(admin, plain.id)
  assert.deepEqual([fitted.handover.state, fitted.frozen, fitted.moves], [null, false, ['talk', 'work', 'fitting', 'ready', 'done']])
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
  await go(initial.id, 'ready')
  assert.equal(await post(master, repairPath, { mark: 'send' }), 422)
  assert.equal(await post(master, repairPath, { mark: 'issue' }), 422)
  // Счёт с доставкой выставляет только администратор, без её цены он не уходит.
  assert.deepEqual((await byId(master, initial.id)).moves, ['work', 'fitting'])
  assert.equal(await post(master, stagePath, { from: 'ready', to: 'payment', delivery: '300' }), 422)
  assert.equal(await post(admin, stagePath, { from: 'ready', to: 'payment' }), 422)
  fit = await open(admin, garment)
  await fit.getByRole('button', { name: 'Выставить счёт с доставкой' }).click()
  const askDelivery = admin.getByRole('dialog', { name: 'Счёт с доставкой' })
  await askDelivery.getByLabel('Доставка, ₽').fill('300')
  await askDelivery.getByRole('button', { name: 'Выставить счёт' }).click()
  await until(async () => (await billing(initial.id)).invoice?.amount === 1330051)
  assert.equal((await find()).stage, 'payment')
  await fit.getByText('Ждём оплату. Изделие отдаём').waitFor()
  assert.equal(await post(admin, repairPath, { mark: 'send' }), 422)
  // Счёт можно отозвать и выставить заново.
  assert.equal(await post(admin, repairPath + '/method', { method: 'pickup' }), 422)
  await fit.getByRole('button', { name: 'Отозвать счёт' }).click()
  await until(async () => (await billing(initial.id)).invoice === null)
  await settle(initial.id, '500')
  fit = await open(master, garment)
  await fit.getByRole('button', { name: 'Отметить передачу в доставку' }).click()
  await until(async () => (await byId(admin, initial.id)).handover.state === 'sent')
  assert.equal(await post(admin, repairPath + '/method', { method: 'pickup' }), 422)
  await fit.getByRole('button', { name: 'Отметить, что доставлено' }).click()
  await until(async () => (await byId(admin, initial.id)).handover.state === 'delivered')
  repair = await byId(admin, initial.id)
  assert.deepEqual(repair.handover.history.map(h => [h.field, h.to, h.revert]), [
    ['inbound_state', 'received', false], ['inbound_state', 'waiting', true], ['inbound_state', 'received', false],
    ['handover_method', 'delivery', false], ['shipment', shipment, false],
    ['handover_state', 'sent', false], ['handover_state', 'delivered', false],
  ])
  assert.deepEqual(repair.handover.history.slice(-2).map(h => h.author), ['master@atelier.test', 'master@atelier.test'])
  assert.deepEqual([repair.billing.balance, repair.billing.delivery, repair.billing.payments.map(p => [p.amount, p.manual]), repair.stage],
    [0, 50000, [[1350051, false]], 'payment'])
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
  // Состоявшиеся примерки нумеруются по порядку, неявка номера не получает.
  assert.equal(await post(admin, '/orders/' + plain.id + '/email', { email: payerMail }), 302)
  assert.deepEqual((await cabinet(payer)).orders.find(o => o.id === plain.id).meetings.map(m => [m.status, m.n]),
    [['held', 1], ['noshow', null], ['held', 2]])
  assert.equal(await post(admin, '/orders/' + plain.id + '/email', { email: 'x-' + payerMail }), 302)

  const orders = await queue(master)
  assert(orders.some(o => o.id === initial.id))
  for (const order of orders) {
    assert.deepEqual(Object.keys(order).sort(),
      ['attachments','attention','can_meet','cancelled','customer','due','frozen','garment','handover','history','id','meetings','moves',
        'notes','phone','reference','service','stage','unprepaid'])
  }
  const html = await source(master, '/orders')
  assert(!/price|deposit|payments|balance|shipment|1300051|0000-0000-42|admin_notes|Только для администратора|Ждёт расчёт/.test(html))
  for (const action of ['invoices', 'invoices/1/revoke', 'price', 'cancel', 'refunds', 'refunds/1/retry', 'receipts/1/retry', 'receipts/1/manual']) {
    assert.equal(await post(master, '/orders/' + initial.id + '/' + action, { kind: 'full', work: 1, delivery: '0' }), 403)
  }
  assert.equal(await post(master, '/orders', { role: 'admin' }), 403)
  assert.deepEqual((await find()).history.slice(7).map(h => h.to_stage), ['ready', 'payment'])
  assert.equal((await master.request.post(base + '/orders')).status(), 419)
  }

  if (part('request')) {
  // #7: заявка с формы гостем — файлы, UTM, согласия; дубли, спам, права на вложения, заказ из заявки.
  const guest = await browser.newPage({ viewport: { width: 360, height: 800 } })
  guest.setDefaultTimeout(6500)
  guest.on('pageerror', console.error)
  const outside = []
  await guest.route('**/*', route => {
    if (route.request().url().startsWith(base)) return route.continue()
    outside.push(route.request().url())
    return route.abort()
  })
  // Главная ателье: без входа, шапка и подвал ведут на сайт, но ничего с него не загружают.
  await guest.goto(base + '/?utm_source=test-ads&utm_campaign=spring')
  await guest.getByRole('heading', { name: /Сошьём и.подгоним по.вашей фигуре/ }).waitFor()
  assert.equal(await guest.getByRole('banner').getByRole('link', { name: 'VOVSUDA' }).getAttribute('href'), 'https://vovsuda.com/')
  // Чего ателье не умеет само, на странице нет: ни форм, ни полей, ни поиска, подписки и «Заказать звонок».
  assert.equal(await guest.locator('form, input').count(), 0)
  assert.equal(await guest.getByText(/Поиск|Подписаться|Заказать звонок/).count(), 0)
  assert.equal(await guest.getByRole('link', { name: 'Мои заказы' }).getAttribute('href'), '/atelier/kabinet')
  // Ноутбук: кнопки видны без прокрутки, первый экран не наезжает на отступ следующего блока.
  const phone = guest.viewportSize()
  await guest.setViewportSize({ width: 1366, height: 641 })
  const [actions, panel, start] = await Promise.all(['.hero-actions', '.hero-label', '#start-title'].map(selector => guest.locator(selector).first().boundingBox()))
  assert(actions.y + actions.height <= 641, 'Кнопки главной ниже первого экрана')
  assert(start.y - panel.y - panel.height >= 90, 'Первый экран наезжает на «С чего начать»')
  await guest.setViewportSize(phone)
  await guest.getByRole('button', { name: 'Меню' }).click()
  const side = guest.getByRole('dialog', { name: 'Меню сайта' })
  await side.getByText('Покупателям').click()
  assert.equal(await side.getByRole('link', { name: 'Возврат' }).getAttribute('href'), 'https://vovsuda.com/help/warranty/')
  await guest.keyboard.press('Escape')
  await side.waitFor({ state: 'hidden' })
  await guest.getByRole('contentinfo').getByText('Стилистам').click()
  await guest.getByRole('contentinfo').getByRole('link', { name: 'Политика конфиденциальности' }).waitFor()
  for (const width of [360, 768, 1024, 1440]) {
    await guest.setViewportSize({ width, height: 800 })
    assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'главная, ширина ' + width)
  }
  await guest.getByRole('button', { name: 'Каталог' }).click()
  await guest.getByRole('link', { name: 'Верхняя одежда' }).waitFor()
  await guest.keyboard.press('Escape')
  await guest.getByRole('link', { name: 'Верхняя одежда' }).waitFor({ state: 'hidden' })
  await guest.setViewportSize({ width: 360, height: 800 })
  assert.deepEqual(outside, [])
  // Модель и путь с главной подставляются в заявку, рекламные метки не теряются.
  assert.equal(new URL(await guest.getByRole('link', { name: /Водолазка плиссе/ }).getAttribute('href'), base).searchParams.get('garment'), 'Водолазка плиссе')
  await guest.getByRole('link', { name: /Своя идея/ }).click()
  await guest.waitForURL(base + '/zayavka?**')
  assert(await guest.getByRole('radio', { name: /Разработка и пошив новой модели/ }).isChecked())
  const wanted = 'Заявочное платье ' + randomUUID().slice(0, 8)
  // Почта своя в каждом прогоне: журнал писем от прошлого прогона остаётся.
  const veraMail = 'vera-' + randomUUID().slice(0, 8) + '-s-ochen-dlinnym-imenem-yashchika-dlya-proverki@example.test'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')
  // Пустая форма: ошибки у своих полей, фокус на первом.
  await guest.waitForTimeout(3100)
  await guest.getByRole('button', { name: 'Отправить заявку' }).click()
  await guest.getByText('Опишите изделие').waitFor()
  assert.equal(await guest.evaluate(() => document.activeElement.id), 'garment')
  assert.equal(await guest.locator('[aria-invalid=true]').count(), 5)
  assert.equal(await guest.getByRole('link', { name: /vovsuda\.com/ }).getAttribute('href'), 'https://vovsuda.com/')
  await guest.getByRole('radio', { name: /Ремонт и подгонка/ }).check()
  await guest.getByRole('complementary', { name: 'Ваша заявка' }).getByText('Ремонт и подгонка').waitFor()
  await guest.getByRole('radio', { name: /Разработка и пошив новой модели/ }).check()
  await guest.getByLabel('Изделие', { exact: true }).fill(wanted)
  await guest.getByLabel('Имя и фамилия').fill('Вера Заявкина')
  // Телефон форматируется по ходу ввода: с любым началом, при вставке и автозаполнении.
  const tel = guest.getByLabel('Телефон')
  const full = '+7 000 000-00-07'
  const telIs = async (value, caret) => assert.deepEqual(await tel.evaluate(el => [el.value, el.selectionStart]), [value, caret ?? value.length])
  const caretTo = at => tel.evaluate((el, n) => { el.focus(); el.setSelectionRange(n, n) }, at)
  for (const start of ['8', '7', '+7', '']) {
    await tel.fill('')
    await tel.pressSequentially(start + '000')
    await telIs('+7 000')
    await tel.pressSequentially('0000007')
    await telIs(full)
  }
  await tel.press('5') // Лишняя цифра номер не меняет.
  await telIs(full)
  for (const text of ['80000000007', '8 (000) 000-00-07', '+7(000)0000007', '0000000007', '\u202a+7 000 000 00 07\u202c', '+7 +7 000 000-00-07', '+7 8 000 000-00-07']) {
    await tel.fill(text)
    await telIs(full)
  }
  // Правка в середине: курсор остаётся у своей цифры, разделитель не мешает стирать в обе стороны.
  await tel.fill('+7 912 345-67-89')
  await caretTo(8)
  await tel.press('Backspace')
  await telIs('+7 912 456-78-9', 6)
  await tel.press('3')
  await telIs('+7 912 345-67-89', 8)
  await caretTo(7)
  await tel.press('Backspace')
  await tel.press('Backspace')
  await telIs('+7 913 456-78-9', 5)
  await tel.fill('+7 912 345-67-89')
  await caretTo(6)
  await tel.press('Delete')
  await telIs('+7 912 345-67-89', 7)
  await tel.press('Delete')
  await telIs('+7 912 456-78-9', 7)
  for (let i = 0; i < 20; i++) await tel.press('End').then(() => tel.press('Backspace'))
  await telIs('')
  // Иностранный номер не превращается в похожий российский, неполный не уходит на сервер.
  await tel.fill('+375 29 000-00-07')
  await telIs('+375 29 000-00-07')
  let posts = 0
  const count = request => { if (request.method() === 'POST') posts++ }
  guest.on('request', count)
  for (const text of ['+375 29 000-00-07', '+7 000 000-00-0']) {
    await tel.fill(text)
    await guest.getByRole('button', { name: 'Отправить заявку' }).click()
    await guest.getByText('Нужен российский номер').waitFor()
    assert.equal(await guest.evaluate(() => document.activeElement.id), 'phone')
  }
  guest.off('request', count)
  assert.equal(posts, 0)
  await tel.fill(full)
  await guest.getByText('Нужен российский номер').waitFor({ state: 'hidden' })
  await guest.getByLabel('Почта').fill(veraMail.toUpperCase())
  // Дата по-русски, хотя браузер английский. Поле не шире соседнего.
  assert.equal(await guest.evaluate(() => navigator.language), 'en-US')
  const date = guest.getByLabel('Когда нужно изделие')
  const [dateBox, linkBox] = await Promise.all([date, guest.getByLabel('Ссылка на пример')].map(field => field.boundingBox()))
  assert.deepEqual([dateBox.x, dateBox.width, dateBox.height], [linkBox.x, linkBox.width, linkBox.height])
  assert.equal(await date.getAttribute('placeholder'), 'ДД.ММ.ГГГГ')
  const dateIs = async (value, caret) => assert.deepEqual(await date.evaluate(el => [el.value, el.selectionStart]), [value, caret ?? value.length])
  const dateCaret = at => date.evaluate((el, n) => { el.focus(); el.setSelectionRange(n, n) }, at)
  for (const [typed, shown] of [['01062031', '01.06.2031'], ['01.06.2031', '01.06.2031'], ['1 6 2031', '1.6.2031'], ['1/06/31', '1.06.31']]) {
    await date.fill('')
    await date.pressSequentially(typed)
    await dateIs(shown)
    await date.blur()
    await dateIs('01.06.2031')
  }
  for (const text of ['2031-06-01', ' 01.06.2031 ']) {
    await date.fill(text)
    await dateIs('01.06.2031')
  }
  // Лишняя цифра дату не меняет, точка не мешает стирать, правка в середине не сдвигает остальное.
  await dateCaret(2)
  await date.press('5')
  await dateIs('01.06.2031', 2)
  await dateCaret(3)
  await date.press('Backspace')
  await dateIs('01.06.2031', 2)
  await date.press('Backspace')
  await date.press('5')
  await dateIs('05.06.2031', 2)
  await date.fill('')
  await date.blur()
  assert.equal(await date.getAttribute('aria-invalid'), 'false')
  // Календарь: выбор с клавиатуры и мышью, прошедшие дни закрыты.
  const calendarButton = guest.getByRole('button', { name: 'Выбрать дату в календаре' })
  const calendarPanel = guest.getByRole('dialog', { name: 'Выбор даты' })
  const focused = () => guest.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)
  await calendarButton.click()
  const { today: atelierToday } = (await (await guest.request.get(base + '/zayavka', { headers: { 'X-Inertia': 'true' } })).json()).props
  const [year, monthNo, dayNo] = atelierToday.split('-').map(Number)
  assert.equal(await calendarPanel.locator('[data-day]:not(:disabled)').first().getAttribute('data-day'), atelierToday)
  assert.equal(await calendarPanel.locator('[data-day]:disabled').count(), dayNo - 1)
  assert.equal(await calendarPanel.getByRole('button', { name: 'Предыдущий месяц' }).getAttribute('aria-disabled'), 'true')
  await calendarPanel.getByText(new Date(Date.UTC(year, monthNo - 1, 1)).toLocaleString('ru', { month: 'long', timeZone: 'UTC' }) + ' ' + year).waitFor()
  await guest.keyboard.press('Escape')
  await calendarPanel.waitFor({ state: 'detached' })
  assert.equal(await focused(), 'Выбрать дату в календаре')
  await date.fill('31.05.2031')
  await calendarButton.click()
  await calendarPanel.getByText('май 2031').waitFor()
  assert(!/[a-z]/i.test(await calendarPanel.innerText()))
  assert(await calendarPanel.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth))
  for (const [press, day] of [['ArrowRight', '1 июня 2031'], ['PageDown', '1 июля 2031'], ['PageUp', '1 июня 2031'], ['ArrowDown', '8 июня 2031'], ['Home', '2 июня 2031'], ['ArrowLeft', '1 июня 2031']]) {
    await guest.keyboard.press(press)
    await guest.waitForFunction(text => document.activeElement.getAttribute('aria-label')?.includes(text), ' ' + day)
  }
  await guest.keyboard.press('Tab')
  assert.equal(await focused(), 'Убрать дату')
  await guest.keyboard.press('Shift+Tab')
  await guest.keyboard.press('Enter')
  await calendarPanel.waitFor({ state: 'detached' })
  await dateIs('01.06.2031')
  await calendarButton.click()
  await calendarPanel.getByRole('button', { name: 'Следующий месяц' }).click()
  await calendarPanel.getByText('15', { exact: true }).click()
  assert.equal(await date.inputValue(), '15.07.2031')
  await calendarButton.click()
  await calendarPanel.getByRole('button', { name: 'Убрать дату' }).click()
  assert.equal(await date.inputValue(), '')
  // Несуществующая, недописанная и прошедшая даты не уходят на сервер.
  let datePosts = 0
  const countDates = request => { if (request.method() === 'POST') datePosts++ }
  guest.on('request', countDates)
  for (const [text, error] of [['31.02.2031', 'Проверьте дату'], ['01.06', 'Проверьте дату'], ['01.06.20', 'Выберите дату не раньше сегодняшней']]) {
    await date.fill(text)
    await date.blur()
    await guest.getByText(error).waitFor()
    await guest.getByRole('button', { name: 'Отправить заявку' }).click()
    assert.equal(await guest.evaluate(() => document.activeElement.id), 'date')
    await date.fill('')
    await guest.getByText(error).waitFor({ state: 'hidden' })
  }
  guest.off('request', countDates)
  assert.equal(datePosts, 0)
  await date.fill('01.06.2031')
  await guest.getByLabel('Пожелания').fill('Длина миди')
  await guest.getByLabel('Ссылка на пример').fill('https://example.test/look')
  const picker = guest.getByLabel('Фото или эскизы')
  await picker.setInputFiles([{ name: 'эскиз.png', mimeType: 'image/png', buffer: png },
    { name: 'мерки.pdf', mimeType: 'application/pdf', buffer: pdf }])
  await picker.setInputFiles([{ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }])
  await guest.getByText('подходят только JPG').waitFor()
  await picker.setInputFiles([{ name: 'лишнее.png', mimeType: 'image/png', buffer: png }])
  assert.equal(await guest.locator('.thumbs li').count(), 3)
  await guest.getByRole('button', { name: 'Убрать лишнее.png' }).click()
  assert.equal(await guest.locator('.thumbs li').count(), 2)
  await guest.getByLabel('Откуда вы о нас узнали').selectOption('telegram')
  // #69: ник необязателен, ошибка видна до отправки. С отметкой «нет Telegram» он не нужен и не сохраняется.
  const nick = guest.getByLabel('Ник в Telegram')
  await nick.fill('нет')
  await guest.getByRole('button', { name: 'Отправить заявку' }).click()
  await guest.getByText('Ник начинается с латинской буквы').waitFor()
  assert.equal(await guest.evaluate(() => document.activeElement.id), 'telegram')
  await guest.getByText('У меня нет Telegram').click()
  await guest.getByText('Ник начинается с латинской буквы').waitFor({ state: 'hidden' })
  assert(await nick.isDisabled())
  await guest.getByText('Даю согласие на обработку').click()
  assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.waitForTimeout(3100)
  await guest.getByRole('button', { name: 'Отправить заявку' }).click()
  const thanks = await guest.getByRole('heading', { name: /Заявка № \d+ принята/ }).textContent()
  const requestId = Number(thanks.match(/\d+/)[0])
  const slip = guest.getByRole('complementary', { name: 'Ваша заявка' })
  for (const text of ['Принята · № ' + requestId, wanted, 'Вера Заявкина', '1 июня', 'файлов: 2, ссылка']) await slip.getByText(text).waitFor()
  // Почта заявки видна один показ и не попадает в адрес страницы. После обновления текст обходится без неё.
  await guest.getByText('Заявка оформлена на почту ' + veraMail).waitFor()
  await guest.getByText('Вход — по этой почте и коду из письма').waitFor()
  assert.equal(guest.url(), base + '/zayavka/prinyata')
  assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.reload()
  await guest.getByText('Вход — по почте из заявки и коду из письма').waitFor()
  assert(!(await guest.content()).includes(veraMail))

  const apply = async (fields = {}, files = [], wait = true, uuid) => {
    const props = (await (await guest.request.get(base + '/zayavka', { headers: { 'X-Inertia': 'true' } })).json()).props
    if (wait) await guest.waitForTimeout(3100)
    const token = (await guest.context().cookies()).find(c => c.name === 'vovsuda_atelier_xsrf_testing')
    const multipart = { uuid: uuid ?? props.uuid, started: props.started, service: 'repair', customer: 'Тест Прямая',
      phone: '+7 000 000-00-98', email: 'pryamaya@example.test', garment: 'Прямая заявка', consent_pd: '1', ...fields }
    files.forEach((file, i) => { multipart[`files[${i}]`] = file })
    const response = await guest.request.post(base + '/zayavka', { multipart, maxRedirects: 0,
      headers: { Accept: 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(token.value) } })
    return [response.status(), multipart.uuid]
  }
  const direct = 'Прямая заявка ' + randomUUID().slice(0, 8), directMail = 'pryamaya-' + tag + '@example.test'
  const [created, key] = await apply({ garment: direct, email: directMail, telegram: 'https://t.me/Pryamaya_1?text=hi' })
  assert.equal(created, 302)
  assert.equal((await apply({ garment: direct }, [], false, key))[0], 302)
  const fake = { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('<?php echo 1;') }
  assert.equal((await apply({ garment: direct + ' файл' }, [fake], false))[0], 422)
  const six = Array.from({ length: 6 }, (_, i) => ({ name: i + '.png', mimeType: 'image/png', buffer: png }))
  assert.equal((await apply({ garment: direct + ' шесть' }, six, false))[0], 422)
  assert.equal((await apply({ garment: direct + ' без согласия', consent_pd: '0' }, [], false))[0], 422)
  assert.equal((await apply({ garment: direct + ' без почты', email: '' }, [], false))[0], 422)
  for (const desired_date of ['2020-06-01', '2031-02-31', '01.06.2031']) assert.equal((await apply({ garment: direct + ' дата', desired_date }, [], false))[0], 422)
  // Почта кабинета без входа не принимается.
  assert.equal((await apply({ garment: direct + ' без входа', account: directMail }))[0], 422)
  for (const phone of ['+375 29 000-00-07', '+7 000 000-00-0', '80000000007']) assert.equal((await apply({ garment: direct + ' телефон', phone }, [], false))[0], 422)
  for (const telegram of ['nik', '1nickname', 'ник_клиента', 'a'.repeat(33), 'https://example.test/nickname']) assert.equal((await apply({ garment: direct + ' ник', telegram }, [], false))[0], 422)
  assert.equal((await apply({ garment: direct + ' ловушка', website: 'https://spam.test' }, [], false))[0], 302)
  assert.equal((await apply({ garment: direct + ' быстро' }, [], false))[0], 302)

  const requestsOf = async () => (await (await admin.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props.requests
  let requests = await requestsOf()
  const sent = requests.find(r => r.id === requestId)
  assert.deepEqual([sent.garment, sent.service, sent.status, sent.heard_from, sent.due.slice(0, 10), sent.utm],
    [wanted, 'custom', 'new', 'telegram', '2031-06-01', { source: 'test-ads', campaign: 'spring' }])
  assert.deepEqual(sent.files.map(f => [f.name, f.image]), [['эскиз.png', true], ['мерки.pdf', false]])
  assert(sent.consent_pd_at && sent.consent_pd_version && sent.consent_marketing_at === null)
  assert.equal(sent.email, veraMail)
  assert.equal(requests.filter(r => r.garment === direct).length, 1)
  assert(!requests.some(r => r.garment.startsWith(direct + ' ')))
  const directRequest = requests.find(r => r.garment === direct)
  // Последняя заявка стоит первой, иначе её не видно под старыми.
  const newestFirst = requests.filter(r => r.status === 'new').map(r => r.id)
  assert(directRequest.id > requestId && newestFirst.length > 1)
  assert.deepEqual(newestFirst, [...newestFirst].sort((a, b) => b - a))
  assert.deepEqual([sent.no_telegram, sent.telegram, directRequest.no_telegram, directRequest.telegram], [true, null, false, 'Pryamaya_1'])

  // #61: заявка сразу видна в кабинете, вход — по почте из неё. Только своя и без контактов, пожеланий, файлов и цены.
  const vera = await fresh()
  await signIn(vera, veraMail)
  await vera.getByRole('heading', { name: wanted }).waitFor()
  await vera.getByText('Заявка на рассмотрении', { exact: true }).waitFor()
  assert.equal(await vera.getByRole('link', { name: wanted }).count(), 0)
  assert(await vera.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const waiting = await cabinet(vera)
  assert.deepEqual([waiting.orders, waiting.requests], [[], [{ id: requestId, garment: wanted, service: 'custom', closed: false, talk: false,
    sent: new Intl.DateTimeFormat('sv', { timeZone: 'Europe/Moscow' }).format(new Date(sent.created_at.replace(' ', 'T') + 'Z')) }]])
  assert(!/Вера|000-00-07|Длина миди|2031|look|эскиз|мерки|uuid/.test(JSON.stringify(waiting)))
  assert.equal((await vera.request.get(base + '/kabinet/orders/' + requestId + '/photo')).status(), 404)

  // Вложения: гостю — вход, мастеру до заказа — 403, администратору — файл с защитными заголовками.
  assert(!('requests' in (await (await master.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props))
  assert.equal((await guest.request.get(base + sent.files[0].url.slice('/atelier'.length), { maxRedirects: 0 })).status(), 302)
  assert.equal((await master.request.get(base + sent.files[0].url.slice('/atelier'.length))).status(), 403)
  const image = await admin.request.get(base + sent.files[0].url.slice('/atelier'.length))
  assert.deepEqual([image.status(), image.headers()['content-type'], image.headers()['x-content-type-options']],
    [200, 'image/png', 'nosniff'])
  assert.deepEqual(await image.body(), png)
  assert.match((await admin.request.get(base + sent.files[1].url.slice('/atelier'.length))).headers()['content-disposition'], /^attachment/)
  assert.equal(await post(master, `/requests/${directRequest.id}/status`, { from: 'new', to: 'closed' }), 403)
  // Новую заявку можно взять только в согласование. Не договорились — в «Завершённые», повтор ничего не меняет.
  for (const to of ['closed', 'work', 'agreed']) assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'new', to }), 422)
  for (const [from, to] of [['new', 'talk'], ['talk', 'closed'], ['talk', 'closed']]) assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from, to }), 302)
  assert.equal((await requestsOf()).find(r => r.id === directRequest.id).status, 'closed')
  // Закрытая без заказа видна в истории 30 дней. Потом её нет, и код на эту почту не уходит, а ответ прежний.
  const denied = await fresh()
  await signIn(denied, directMail)
  await denied.getByRole('heading', { name: 'История' }).waitFor()
  await denied.getByText('Заявка закрыта', { exact: true }).waitFor()
  const handled = days => execFileSync('php', ['-r', `require 'vendor/autoload.php'; $app = require 'bootstrap/app.php';
    $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap();
    DB::table('order_requests')->where('id', ${directRequest.id})->update(['handled_at' => now()->subDays(${days})]);
    DB::table('client_codes')->where('email', '${directMail}')->delete();`], { env })
  handled(29)
  assert.deepEqual((await cabinet(denied)).requests.map(r => [r.id, r.closed]), [[directRequest.id, true]])
  handled(31)
  assert.deepEqual((await cabinet(denied)).requests, [])
  await denied.reload()
  await denied.getByText('По этой почте заявок и заказов пока нет').waitFor()
  await denied.getByRole('button', { name: 'Выйти' }).click()
  await denied.getByRole('button', { name: 'Получить код' }).waitFor()
  await askCode(denied, directMail)
  await denied.waitForTimeout(500)
  assert.equal(mails(directMail).length, 1)
  assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'closed', to: 'new' }), 302)
  // Вернули в новые — код снова приходит, и заявка опять на рассмотрении.
  assert.equal(await post(denied, '/kabinet/kod', { email: directMail }), 302)
  await denied.getByLabel('Код из письма').fill(await codeOf(directMail, 2))
  await denied.getByRole('button', { name: 'Войти' }).click()
  await denied.getByText('Заявка на рассмотрении', { exact: true }).waitFor()
  await denied.context().close()

  // Заказ из заявки в интерфейсе администратора: поля переносятся, вложения видит мастер.
  await admin.goto(base + '/orders')
  await filter(admin, /^Заявки/)
  // Заявку переводят тем же списком, что и заказ, не открывая её. Новую — только в согласование, дальше куда угодно.
  const directCard = admin.locator(`[data-card=request${directRequest.id}]`)
  const directStage = directCard.getByRole('combobox', { name: 'Стадия' })
  const listed = select => select.evaluate(node => [...node.options].map(option => option.label))
  assert.deepEqual(await listed(directStage), ['Заявки', 'Согласование'])
  await directStage.selectOption({ label: 'Согласование' })
  await directCard.waitFor({ state: 'detached' })
  assert.equal(admin.url(), base + '/orders')
  await filter(admin, /^Согласование/)
  assert.deepEqual(await listed(directStage), ['Заявки', 'Согласование', 'Ожидает предоплаты', 'В работе', 'Ожидается примерка',
    'Готово к выдаче', 'Ожидает финальной оплаты', 'Завершённые'])
  assert.equal(await directCard.getByRole('button').count(), 0)
  await directStage.selectOption({ label: 'Завершённые' })
  await directCard.waitFor({ state: 'detached' })
  await filter(admin, /^Завершённые/)
  assert.equal(await directStage.evaluate(node => node.selectedOptions[0].label), 'Отменён')
  await directStage.selectOption({ label: 'Заявки' })
  await directCard.waitFor({ state: 'detached' })
  await filter(admin, /^Заявки/)
  await admin.locator(`[data-card=request${requestId}]`).getByRole('link', { name: wanted }).click()
  const requestCard = admin.locator('.acard')
  await requestCard.getByRole('heading', { name: wanted }).waitFor()
  assert.equal(admin.url(), base + '/requests/' + requestId)
  await requestCard.getByRole('button', { name: 'Открыть эскиз.png' }).click()
  await admin.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  // Согласование: заявка в своей колонке, записи о разговоре остаются в ней, мастер её не видит, клиент видит новый статус.
  const cardStage = requestCard.getByRole('combobox', { name: 'Стадия' })
  assert.deepEqual([await requestCard.getByText('Записи к заказу').count(), await requestCard.locator('.btn:not(.back)').count()], [0, 0])
  await cardStage.selectOption({ label: 'Согласование' })
  await requestCard.getByText('Чтобы передать в работу, укажите стоимость').waitFor()
  assert.deepEqual(await requestCard.locator('.btn:not(.back):not(a)').count(), 0)
  assert.equal(await post(master, `/requests/${requestId}/notes`, { notes: 'x' }), 403)
  assert.equal(await note(admin, 'Комментарий мастеру').inputValue(), 'Длина миди')
  await note(admin, 'Комментарий мастеру').fill('Длина миди, подклад')
  await note(admin, 'Заметки по заказу').fill('Ждёт расчёт ' + tag)
  await note(admin, 'Заметки по заказу').blur()
  await until(async () => (await requestsOf()).find(r => r.id === requestId).admin_notes === 'Ждёт расчёт ' + tag)
  assert((await source(admin, '/orders')).includes(wanted) && !(await source(master, '/orders')).includes(wanted))
  assert.equal((await master.request.get(base + '/requests/' + requestId)).status(), 403)
  const talking = await cabinet(vera)
  assert.deepEqual([talking.orders, talking.requests.map(r => [r.id, r.closed, r.talk])], [[], [[requestId, false, true]]])
  assert(!JSON.stringify(talking).includes('Ждёт расчёт'))
  await vera.reload()
  await vera.getByText('Согласуем детали', { exact: true }).waitFor()
  {
    // На доске заявку можно перетащить в согласование и обратно.
    const desk = await browser.newPage({ viewport: { width: 1440, height: 760 }, storageState: await admin.context().storageState() })
    desk.setDefaultTimeout(6500)
    desk.on('pageerror', console.error)
    await desk.goto(base + '/orders')
    assert.deepEqual((await desk.locator('.col h2').allTextContents()).map(text => text.replace(/\d+$/, '')), ['Заявки', 'Согласование',
      'Ожидает предоплаты', 'В работе', 'Ожидается примерка', 'Готово к выдаче', 'Ожидает финальной оплаты', 'Завершённые'])
    await desk.getByLabel('Поиск').fill(wanted)
    const spot = title => desk.getByRole('region', { name: title }).locator(`[data-card=request${requestId}]`)
    const drag = (from, to) => spot(from).locator('.bc-title').dragTo(desk.getByRole('region', { name: to }).locator('.cards'))
    await spot('Согласование').getByText('Ждёт расчёт ' + tag).waitFor()
    await drag('Согласование', 'Заявки')
    await spot('Заявки').waitFor()
    await drag('Заявки', 'В работе')
    await desk.getByText('Сначала переведите заявку в «Согласование»').waitFor()
    await drag('Заявки', 'Согласование')
    await spot('Согласование').waitFor()
    // Без стоимости в работу не передать ни мышью, ни списком: карточка открывается на этом поле.
    await drag('Согласование', 'В работе')
    await desk.getByText('Укажите стоимость, чтобы передать в работу').waitFor()
    await desk.waitForFunction(() => document.activeElement.id === 'o-price')
    assert.equal(desk.url(), base + '/requests/' + requestId)
    await desk.locator('.acard').getByRole('combobox', { name: 'Стадия' }).selectOption({ label: 'В работе' })
    await desk.waitForFunction(() => document.activeElement.id === 'o-price' && document.querySelector('.acard select.stage').value === 'talk')
    await desk.keyboard.press('Escape')
    await desk.locator('.acard').waitFor({ state: 'detached' })
    assert(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await desk.context().close()
  }
  // Поля заявки уже в карточке и сохраняются сами. Неверная дата не сохраняется, без неё заказ не передать.
  await admin.reload()
  assert.deepEqual([await admin.getByLabel('Изделие').inputValue(), await admin.getByLabel('Срок').inputValue(),
    await note(admin, 'Комментарий мастеру').inputValue(), await note(admin, 'Заметки по заказу').inputValue()],
    [wanted, '01.06.2031', 'Длина миди, подклад', 'Ждёт расчёт ' + tag])
  await admin.getByLabel('Стоимость').fill('5000')
  await admin.getByLabel('Срок').fill('31.02.2031')
  await admin.getByLabel('Срок').blur()
  await requestCard.getByText('Проверьте дату').waitFor()
  await requestCard.getByText('укажите срок').waitFor()
  assert.equal(await requestCard.getByRole('button', { name: HAND }).count(), 0)
  await cardStage.selectOption({ label: 'Ожидает предоплаты' })
  await admin.getByText('Сначала исправьте').waitFor()
  await admin.waitForFunction(() => document.activeElement.id === 'o-due')
  assert.deepEqual((await requestsOf()).find(r => r.id === requestId).talk, { price: 500000, deposit: 250000, missing: [] })
  await admin.getByLabel('Срок').fill('01.06.2031')
  await requestCard.getByRole('button', { name: HAND }).click()
  await requestCard.getByText('Ждём оплату: этап 1').waitFor()
  requests = await requestsOf()
  assert(!requests.some(r => r.id === requestId))
  const made = (await queue(master)).find(o => o.garment === wanted)
  assert.equal(admin.url(), base + '/orders/' + made.id)
  // Принятая заявка ведёт в свой заказ, второй раз её не принять.
  await admin.goto(base + '/requests/' + requestId)
  assert.equal(admin.url(), base + '/orders/' + made.id)
  assert.equal(await post(admin, `/requests/${requestId}/status`, { from: 'talk', to: 'agreed' }), 422)
  assert.deepEqual([made.attachments.length, made.reference, made.service], [2, 'https://example.test/look', 'custom'])
  assert.deepEqual([made.stage, made.notes], ['prepay', 'Длина миди, подклад'])
  const madeFull = await byId(admin, made.id)
  assert.deepEqual([madeFull.email, madeFull.admin_notes, madeFull.billing.invoice.amount], [veraMail, 'Ждёт расчёт ' + tag, 250000])
  assert.equal((await master.request.get(base + made.attachments[0].url.slice('/atelier'.length))).status(), 200)
  // В кабинете на месте заявки теперь заказ.
  const settled = await cabinet(vera)
  assert.deepEqual([settled.orders.map(o => o.id), settled.requests], [[made.id], []])
  await vera.reload()
  await vera.getByRole('link', { name: wanted }).waitFor()
  assert.equal(await vera.getByText(/Заявка на рассмотрении|Согласуем детали/).count(), 0)
  // Клиент видит снимок из своей заявки. Если заказ передали на другую почту, прежнее вложение не открывается.
  const snap = '/kabinet/orders/' + made.id + '/photo'
  const photo = await vera.request.get(base + snap)
  assert.deepEqual([photo.status(), photo.headers()['content-type'], photo.headers()['x-content-type-options']], [200, 'image/png', 'nosniff'])
  assert.equal((await cabinet(vera)).orders[0].photo, '/atelier' + snap)
  assert.equal((await payer.request.get(base + snap)).status(), 404)
  assert.equal(await post(admin, '/orders/' + made.id + '/email', { email: payerMail }), 302)
  assert.equal((await vera.request.get(base + snap)).status(), 404)
  assert.equal((await payer.request.get(base + snap)).status(), 404)
  assert.equal((await cabinet(payer)).orders.find(o => o.id === made.id).photo, null)
  const moved = await cabinet(vera)
  assert.deepEqual([moved.orders, moved.requests], [[], []])
  assert.equal(await post(admin, '/orders/' + made.id + '/email', { email: veraMail }), 302)
  await vera.context().close()
  // #69: ник — ссылка на переписку в заявке и в заказе, в заказе его исправляют. Мастер его не получает.
  await admin.goto(base + '/requests/' + directRequest.id)
  const nickLink = name => requestCard.getByRole('link', { name: '@' + name, exact: true })
  assert.deepEqual([await nickLink('Pryamaya_1').getAttribute('href'), await nickLink('Pryamaya_1').getAttribute('target')], ['https://t.me/Pryamaya_1', '_blank'])
  await cardStage.selectOption({ label: 'Согласование' })
  assert.equal(await admin.getByLabel('Ник в Telegram').inputValue(), 'Pryamaya_1')
  assert.equal(await requestCard.getByRole('link', { name: 'Написать в Telegram' }).getAttribute('href'), 'https://t.me/Pryamaya_1')
  await admin.getByLabel('Стоимость').fill('1000')
  await admin.getByLabel('Срок').fill('01.06.2031')
  await requestCard.getByRole('button', { name: HAND }).click()
  await nickLink('Pryamaya_1').waitFor()
  const nicked = (await queue(admin)).find(o => o.garment === direct)
  assert.deepEqual([nicked.telegram, nicked.no_telegram], ['Pryamaya_1', false])
  const nickRow = requestCard.locator('dt', { hasText: 'Telegram' }).locator('+ dd')
  await nickRow.getByRole('button', { name: 'изменить' }).click()
  await admin.getByLabel('Ник в Telegram').fill('ник')
  await admin.locator('#telegram-edit').getByRole('button', { name: 'Сохранить' }).click()
  await requestCard.getByText('Ник начинается с латинской буквы').waitFor()
  await admin.getByLabel('Ник в Telegram').fill('@ispravlen_1')
  await admin.locator('#telegram-edit').getByRole('button', { name: 'Сохранить' }).click()
  await nickLink('ispravlen_1').waitFor()
  assert.equal((await byId(admin, nicked.id)).telegram, 'ispravlen_1')
  const masterSees = await source(master, '/orders/' + nicked.id)
  assert(masterSees.includes(direct) && !/ispravlen_1|Pryamaya_1|telegram/i.test(masterSees))
  assert.equal(await post(master, '/orders/' + nicked.id + '/telegram', { telegram: 'master_nick' }), 403)
  assert.equal(await post(admin, '/orders/' + nicked.id + '/telegram', { telegram: '' }), 302)
  assert.deepEqual([(await byId(admin, nicked.id)).telegram, (await byId(admin, nicked.id)).no_telegram], [null, false])
  await guest.close()
  assert((await source(admin, '/orders')).includes('Ждёт расчёт ' + tag) && !/admin_notes|Ждёт расчёт/.test(await source(master, '/orders')))
  // Письмо о заявке — без имени и изделия.
  await notify(later())
  const formMail = mails(veraMail).map(qp).find(text => text.includes('Мы получили вашу заявку № ' + requestId + '.'))
  assert(formMail && !formMail.includes('Вера') && !formMail.includes(wanted) && formMail.includes('http://127.0.0.1:8123/atelier/kabinet'))
  }

  if (part('staff')) {
  const plain = { id: await crmless('Для сотрудников') }, pattern = 'Для сотрудников ' + tag
  // #6: сотрудники — приглашение, права при прямых запросах, роль, блокировка, новый пароль, сессии.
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
  const statusOf = async page => (await page.request.get(base + '/orders', { maxRedirects: 0 })).status()
  const setPassword = async (page, url, password, button) => {
    await page.goto(url)
    await page.getByLabel('Пароль, не короче 10 символов').fill(password)
    await page.getByLabel('Пароль ещё раз').fill(password)
    await page.getByRole('button', { name: button }).click()
    await page.getByRole('heading', { name: 'Заказы' }).waitFor()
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
  await hirePage.getByText('Мастер · Новая Мастерова').waitFor()
  assert.equal(await hirePage.getByRole('link', { name: 'Сотрудники' }).count(), 0)
  assert((await queue(hirePage)).every(o => !('price' in o) && !('billing' in o)))
  assert(await hirePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const reused = await fresh()
  await reused.goto(invite)
  await reused.getByText('Ссылка недействительна').waitFor()
  await reused.context().close()

  // Роль меняется сразу, без повторного входа.
  assert.equal(await post(admin, `/staff/${hire.id}/role`, { role: 'admin' }), 302)
  assert('billing' in (await queue(hirePage))[0])
  assert.equal(await post(admin, `/staff/${hire.id}/role`, { role: 'master' }), 302)
  assert.equal(await post(admin, `/staff/${hire.id}/role`, { role: 'master' }), 302)
  assert(!('billing' in (await queue(hirePage))[0]))

  // Блокировка завершает обе сессии сотрудника, включая ту, что не делала запросов, и не возвращает их после разблокировки.
  const other = await fresh()
  // Ссылка на заказ, открытая до входа, после входа ведёт в этот заказ.
  await other.goto(base + '/orders/' + plain.id)
  assert.equal(other.url(), base + '/login')
  await other.getByLabel('Почта').fill(newcomer)
  await other.getByLabel('Пароль').fill('hire-pass-01')
  await other.getByText('Войти').click()
  await other.locator('.acard').getByRole('heading', { name: pattern }).waitFor()
  assert.equal(other.url(), base + '/orders/' + plain.id)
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
  await other.getByRole('heading', { name: 'Заказы' }).waitFor()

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
  }

  if (part('board')) {
  {
    // Исключения администратора: работа без предоплаты и без почты, сдача без примерки, один счёт на всё в конце.
    const name = 'Без предоплаты ' + tag
    assert.equal(await post(admin, '/orders', { customer: 'Тест Доверова', phone: '+70000000045', garment: name,
      service: 'custom', due: '2031-07-01', price: '1000', deposit: '400' }), 302)
    const { id } = (await queue(admin)).find(o => o.garment === name)
    const path = '/orders/' + id + '/stage'
    assert.equal((await billing(id)).invoice, null)
    const card = await open(admin, name)
    await card.getByText('Укажите почту клиента', { exact: true }).waitFor()
    // Почту вписали: счёт ушёл сам.
    assert.equal(await post(admin, '/orders/' + id + '/email', { email: payerMail }), 302)
    assert.deepEqual([(await billing(id)).invoice.kind, (await billing(id)).invoice.amount], ['stage1', 40000])
    await go(id, 'work')
    const order = await byId(master, id)
    assert.deepEqual([order.unprepaid, order.moves, (await billing(id)).invoice.kind], [true, ['fitting'], 'stage1'])
    const seen = await open(master, name)
    await seen.getByText('Предоплата не получена').waitFor()
    // Ещё не оплатили: можно вернуть в ожидание. Мастеру нельзя.
    assert.equal(await post(master, path, { from: 'work', to: 'prepay' }), 422)
    await go(id, 'prepay', 'work', 'ready', 'payment')
    assert.deepEqual([(await billing(id)).invoice.kind, (await billing(id)).invoice.amount], ['full', 100000])
    // Клиент начал платить: вернуть в работу нельзя, пока платёж не закончится.
    assert.equal(await post(payer, '/kabinet/orders/' + id + '/pay', { invoice: (await billing(id)).invoice.id, terms: true }), 302)
    assert.equal(await post(admin, path, { from: 'payment', to: 'work' }), 422)
    kassa.finish(kassa.payments.at(-1))
    assert.equal(await webhook({ id: kassa.payments.at(-1).id }), 200)
    const mine = async () => (await cabinet(payer)).orders.find(o => o.id === id).status
    assert.equal(await mine(), 'paid')
    const board = await open(admin, name)
    await board.getByRole('button', { name: 'Отметить выдачу клиенту' }).waitFor()
    // Оплачено целиком, но вернули в работу: деньги на месте, финальная оплата больше не нужна.
    await go(id, 'work')
    assert.equal(await mine(), 'work')
    await go(id, 'ready')
    const again = await byId(admin, id)
    assert.deepEqual([again.moves, again.handover.marks, again.billing.balance, again.billing.offer], [['talk', 'work', 'fitting', 'done'], ['issue'], 0, null])
    assert.equal(await post(master, '/orders/' + id + '/handover', { mark: 'issue' }), 302)
    // Отказ до предоплаты: отмена с причиной, счёт отозван.
    assert.equal(await post(admin, '/orders', { customer: 'Тест Отказова', phone: '+70000000046', email: payerMail, garment: 'Отказ ' + tag,
      service: 'pattern', due: '2031-07-01', price: '1000', deposit: '400' }), 302)
    const refused = (await queue(admin)).find(o => o.garment === 'Отказ ' + tag)
    assert.equal(await post(admin, '/orders/' + refused.id + '/cancel', { reason: 'Клиент передумал' }), 302)
    const gone = await byId(admin, refused.id)
    assert.deepEqual([gone.cancelled, gone.moves, gone.billing.invoice], [true, ['talk', 'prepay', 'work', 'fitting', 'ready', 'payment'], null])
  }

  {
    // Стоимость и части оплаты правит администратор прямо в блоке «Оплата».
    const make = async (name, fields) => {
      assert.equal(await post(admin, '/orders', { customer: 'Тест Ценова', phone: '+70000000047', email: payerMail, garment: name + ' ' + tag,
        due: '2031-07-01', price: '1000', deposit: '0', ...fields }), 302)
      return (await queue(admin)).find(o => o.garment === name + ' ' + tag).id
    }
    const reprice = (id, price, deposit = '0') => post(admin, '/orders/' + id + '/price', { price, deposit })
    const bills = async id => { const { invoice: i } = await billing(id); return i && [i.kind, i.amount, i.delivery] }
    const pay = async id => post(payer, '/kabinet/orders/' + id + '/pay', { invoice: (await billing(id)).invoice.id, terms: true })
    const give = id => post(master, '/orders/' + id + '/handover', { mark: 'issue' })
    const id = await make('Новая цена', { service: 'pattern', deposit: '400' })
    const old = (await billing(id)).invoice.id
    const card = await open(admin, 'Новая цена ' + tag)
    const [total, one, two] = ['Стоимость, ₽', /^Этап 1, ₽/, 'Этап 2, ₽'].map(name => card.getByLabel(name))
    const sums = () => Promise.all([total, one, two].map(field => field.inputValue()))
    await card.getByRole('button', { name: 'Изменить стоимость' }).click()
    assert.deepEqual(await sums(), ['1000', '400', '600'])
    await total.fill('1 200')
    assert.deepEqual(await sums(), ['1 200', '400', '800'])
    await one.fill('500,50')
    assert.deepEqual(await sums(), ['1 200', '500,50', '699.5'])
    await two.fill('600')
    assert.deepEqual(await sums(), ['1 200', '600', '600'])
    assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await card.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await until(async () => (await billing(id)).price === 120000)
    await total.waitFor({ state: 'detached' })
    // Прежний счёт отозван, новый ушёл сам. По старому заплатить нельзя.
    assert.deepEqual(await bills(id), ['stage1', 60000, 0])
    assert.notEqual((await billing(id)).invoice.id, old)
    assert.equal(await post(payer, '/kabinet/orders/' + id + '/pay', { invoice: old, terms: true }), 422)
    for (const [price, deposit] of [['1200', '1200'], ['1200', '0'], ['0', '0'], ['abc', '600']]) assert.equal(await reprice(id, price, deposit), 422)
    // Клиент начал платить: ждём конца оплаты. Повтор с теми же суммами ничего не меняет.
    assert.equal(await pay(id), 302)
    assert.equal(await reprice(id, '1300', '600'), 422)
    assert.equal(await reprice(id, '1200', '600'), 302)
    assert.equal((await billing(id)).invoice.paying, true)
    await open(admin, 'Новая цена ' + tag)
    await card.getByText('Стоимость можно будет изменить').waitFor()
    assert.equal(await card.getByRole('button', { name: 'Изменить стоимость' }).count(), 0)
    kassa.finish(kassa.payments.at(-1))
    assert.equal(await webhook({ id: kassa.payments.at(-1).id }), 200)
    // Первый этап оплачен: он не меняется, разница идёт во второй. Меньше оплаченного нельзя, остаток меньше рубля тоже.
    for (const [price, deposit] of [['1300', '700'], ['599', '600'], ['600.50', '600']]) assert.equal(await reprice(id, price, deposit), 422)
    await open(admin, 'Новая цена ' + tag)
    await card.getByRole('button', { name: 'Изменить стоимость' }).click()
    assert.equal(await one.getAttribute('readonly'), '')
    await total.fill('500')
    await card.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await card.getByText(/Уже оплачено 600.₽\. Стоимость не может быть меньше/).waitFor()
    await two.fill('700')
    assert.deepEqual(await sums(), ['1300', '600', '700'])
    await card.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await until(async () => (await billing(id)).price === 130000)
    assert.equal(await bills(id), null)
    await go(id, 'ready', 'payment')
    assert.deepEqual(await bills(id), ['stage2', 70000, 0])
    assert.equal(await reprice(id, '1400', '600'), 302)
    assert.deepEqual(await bills(id), ['stage2', 80000, 0])
    // Стоимость снизили до оплаченного: доплачивать нечего. Подняли — вещь не отдаём, пока не доплатят.
    assert.equal(await reprice(id, '600', '600'), 302)
    assert.deepEqual([await bills(id), (await byId(master, id)).handover.marks], [null, ['issue']])
    assert.equal(await reprice(id, '900', '600'), 302)
    assert.deepEqual([await bills(id), (await byId(master, id)).handover.marks], [['stage2', 30000, 0], []])
    await settle(id)
    assert.equal(await reprice(id, '1000', '600'), 302)
    assert.deepEqual([await bills(id), (await byId(admin, id)).handover.marks, await give(id)], [['rest', 10000, 0], [], 422])
    assert.equal((await cabinet(payer)).orders.find(o => o.id === id).invoice.title, 'Остаток стоимости')
    await settle(id)
    assert.equal(await give(id), 302)
    assert.equal(await reprice(id, '1100', '600'), 422)
    const { price_history } = await byId(admin, id)
    assert.deepEqual(price_history.map(h => h.price[1]), [120000, 130000, 140000, 60000, 90000, 100000])
    assert.deepEqual([price_history[0].price, price_history[0].deposit, price_history[0].author], [[100000, 120000], [40000, 60000], 'admin@atelier.test'])
    await open(admin, 'Новая цена ' + tag)
    await card.getByText('История', { exact: true }).click()
    await card.getByText(/Стоимость: 1.000.₽ → 1.200.₽ · Этап 1: 400.₽ → 600.₽/).waitFor()
    assert.equal(await card.getByRole('button', { name: 'Изменить стоимость' }).count(), 0)

    // Начали без предоплаты: счёт на первый этап при правке остаётся счётом на первый этап, даже когда изделие готово.
    const trusted = await make('Цена без предоплаты', { service: 'custom', deposit: '400' })
    await go(trusted, 'work', 'ready')
    assert.equal(await reprice(trusted, '1500', '700'), 302)
    assert.deepEqual(await bills(trusted), ['stage1', 70000, 0])

    // Ремонт с доставкой оплачен целиком: новая разница — за работу, а не за доставку. Оплаченная доставка остаётся.
    const repair = await make('Цена ремонта', { service: 'repair' })
    assert.equal(await post(admin, '/orders/' + repair + '/handover/method', { method: 'delivery' }), 302)
    await go(repair, 'ready')
    assert.equal(await post(admin, '/orders/' + repair + '/stage', { from: 'ready', to: 'payment', delivery: '300' }), 302)
    assert.equal(await reprice(repair, '1100'), 302)
    assert.deepEqual(await bills(repair), ['full', 140000, 30000])
    await settle(repair)
    assert.equal(await reprice(repair, '1099'), 422)
    assert.equal(await reprice(repair, '1200'), 302)
    assert.deepEqual([await bills(repair), (await billing(repair)).balance], [['rest', 10000, 0], 10000])
    assert.equal(await post(admin, '/orders/' + repair + '/invoices/' + (await billing(repair)).invoice.id + '/revoke', {}), 302)
    assert.deepEqual((await billing(repair)).offer, { kind: 'rest', work: 10000 })
    assert.equal(await post(admin, '/orders/' + repair + '/handover/method', { method: 'pickup' }), 302)
    assert.deepEqual([(await billing(repair)).delivery, (await billing(repair)).balance], [30000, 10000])
    assert.equal(await post(admin, '/orders/' + repair + '/cancel', { reason: 'Отказ' }), 302)
    assert.equal(await reprice(repair, '1300'), 422)
  }

  {
    // Стадия списком на телефоне и мышью на доске, карточка поверх доски, клавиатура.
    assert.equal(await post(admin, '/orders', { customer: 'Тест Досочкин', phone: '+70000000044', email: payerMail, garment: 'Доска ' + tag,
      service: 'pattern', due: '2031-07-01', price: '1000', deposit: '500' }), 302)
    const { id } = (await queue(admin)).find(o => o.garment === 'Доска ' + tag)
    await settle(id)
    const desk = await browser.newPage({ viewport: { width: 390, height: 760 }, storageState: await master.context().storageState() })
    desk.setDefaultTimeout(6500)
    desk.on('pageerror', console.error)
    await desk.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
    await desk.goto(base + '/orders')
    const stageOf = async () => (await byId(admin, id)).stage
    // Список: все стадии, выбрать можно только разрешённые. Стрелка, буква и Escape стадию не меняют, меняет Enter.
    const card = desk.locator(`[data-card=order${id}]`), pick = card.getByRole('combobox', { name: 'Стадия' })
    const at = stage => until(async () => await pick.inputValue() === stage)
    const options = await pick.evaluate(node => [...node.options].map(option => [option.label, option.disabled]))
    assert.deepEqual(options, [['Ожидает предоплаты', true], ['В работе', false], ['Ожидается примерка', false],
      ['Готово к выдаче', true], ['Ожидает финальной оплаты', true]])
    const opened = () => desk.waitForFunction(() => document.querySelector('select:open'))
    const closed = () => desk.waitForFunction(() => !document.querySelector('select:open'))
    let sent = 0
    desk.on('request', request => { if (request.method() === 'POST') sent++ })
    for (const key of ['ArrowDown', 'End', 'a']) {
      await pick.focus()
      await desk.keyboard.press(key)
      await opened()
      await desk.keyboard.press('ArrowDown')
      await desk.keyboard.press('Escape')
      await closed()
    }
    assert.deepEqual([sent, await pick.inputValue(), await stageOf()], [0, 'work', 'work'])
    await desk.keyboard.press('ArrowDown')
    await opened()
    await desk.keyboard.press('ArrowDown')
    await desk.keyboard.press('Enter')
    await at('fitting')
    assert.deepEqual([desk.url(), await stageOf()], [base + '/orders', 'fitting'])
    await desk.getByText(`Доска ${tag}: «Ожидается примерка»`).waitFor()
    await pick.selectOption({ label: 'В работе' })
    await at('work')
    assert.equal(await stageOf(), 'work')
    assert(await pick.evaluate(node => node === document.activeElement))
    // Сервер отказал: стадию уже сменили в другом окне. Видна настоящая.
    await go(id, 'ready')
    await pick.selectOption({ label: 'Ожидается примерка' })
    await desk.getByText('Стадия уже изменена').waitFor()
    await at('ready')
    // Связь пропала: выбор не остаётся на экране.
    await desk.route('**/stage', route => route.abort(), { times: 1 })
    desk.removeListener('pageerror', console.error)
    await pick.selectOption({ label: 'В работе' })
    await desk.getByText('Не сохранилось').waitFor()
    assert.equal(await pick.inputValue(), 'ready')
    desk.on('pageerror', console.error)
    await go(id, 'work')
    await desk.getByRole('button', { name: 'Обновить' }).click()
    await at('work')
    // Компьютер: на карточке доски списка нет, стадию меняет перетаскивание.
    await desk.setViewportSize({ width: 1440, height: 760 })
    await desk.locator('.board').waitFor()
    assert.deepEqual((await desk.locator('.col h2').allTextContents()).map(text => text.replace(/\d+$/, '')),
      ['Ожидает предоплаты', 'В работе', 'Ожидается примерка', 'Готово к выдаче', 'Ожидает финальной оплаты', 'Завершённые'])
    await desk.getByLabel('Поиск').fill('Доска ' + tag)
    const spot = title => desk.getByRole('region', { name: title }).locator(`[data-card=order${id}]`)
    const drag = (from, to) => spot(from).locator('.bc-title').dragTo(desk.getByRole('region', { name: to }).locator('.cards'))
    await spot('В работе').waitFor()
    assert.equal(await desk.locator('.bcard .stage').count(), 0)
    await drag('В работе', 'Ожидается примерка')
    await spot('Ожидается примерка').waitFor()
    assert.deepEqual([desk.url(), await stageOf()], [base + '/orders', 'fitting'])
    await desk.waitForFunction(title => document.activeElement.matches('.bc-title') && document.activeElement.textContent === title, 'Доска ' + tag)
    await drag('Ожидается примерка', 'В работе')
    await spot('В работе').waitFor()
    assert.equal(await stageOf(), 'work')
    // Сервер отказал или пропала связь: карточка стоит там, где заказ на самом деле.
    await go(id, 'ready')
    await drag('В работе', 'Ожидается примерка')
    await desk.getByText('Стадия уже изменена').waitFor()
    await spot('Готово к выдаче').waitFor()
    await desk.route('**/stage', route => route.abort(), { times: 1 })
    desk.removeListener('pageerror', console.error)
    await drag('Готово к выдаче', 'В работе')
    await desk.getByText('Не сохранилось').waitFor()
    await spot('Готово к выдаче').waitFor()
    desk.on('pageerror', console.error)
    await go(id, 'work')
    await desk.getByRole('button', { name: 'Обновить' }).click()
    await spot('В работе').waitFor()
    // Мышью: в неразрешённую стадию и в «Завершённые» карточка не переезжает.
    for (const [title, text] of [['Готово к выдаче', 'Сейчас в эту стадию перевести нельзя'], ['Завершённые', 'Выдачу отмечают в карточке заказа']]) {
      await drag('В работе', title)
      await desk.getByText(text).waitFor()
    }
    assert.equal(await stageOf(), 'work')
    assert.deepEqual((await byId(admin, id)).history.map(h => h.to_stage),
      ['prepay', 'work', 'fitting', 'work', 'ready', 'work', 'fitting', 'work', 'ready', 'work'])
    // Карточка открывается поверх доски, Escape закрывает её и возвращает фокус. Набранное без вопроса не теряется.
    await spot('В работе').getByRole('link', { name: 'Доска ' + tag }).press('Enter')
    const sheet = desk.getByRole('dialog', { name: 'Доска ' + tag })
    await sheet.waitFor()
    assert.equal(desk.url(), base + '/orders/' + id)
    assert(await desk.locator('.board').isVisible() && await desk.locator('.adm-body').evaluate(node => node.inert))
    // Закрашенная кнопка на карточке одна.
    assert.deepEqual(await sheet.locator('.btn:not(.ghost)').allTextContents(), ['Назначить примерку'])
    await sheet.getByRole('button', { name: 'Назначить примерку' }).click()
    await fillWhen(sheet, 'Время следующей примерки', '01.06.2031', '12:00')
    const asked = desk.waitForEvent('dialog')
    const pressed = desk.keyboard.press('Escape')
    await (await asked).dismiss()
    await pressed
    assert(await sheet.isVisible())
    desk.once('dialog', dialog => dialog.accept())
    await desk.keyboard.press('Escape')
    await sheet.waitFor({ state: 'detached' })
    assert.equal(desk.url(), base + '/orders')
    assert.equal(await desk.evaluate(() => document.activeElement.textContent), 'Доска ' + tag)
    for (const width of [1482, 1024, 768, 390, 360]) {
      await desk.setViewportSize({ width, height: 760 })
      for (const path of ['/orders', '/orders/' + id]) {
        await desk.goto(base + path)
        assert(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path + ', ширина ' + width)
      }
    }
    await desk.context().close()
  }

  {
    // Согласование (#67). Новый заказ открывается сразу в нём, введённое сохраняется само, передать в работу можно, когда всё заполнено.
    const desk = await browser.newPage({ viewport: { width: 1900, height: 900 }, storageState: await admin.context().storageState() })
    desk.setDefaultTimeout(6500)
    desk.on('pageerror', console.error)
    await desk.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
    const sheet = desk.locator('.acard')
    const stage = sheet.getByRole('combobox', { name: 'Стадия' })
    const region = title => desk.getByRole('region', { name: title, exact: true })
    const spot = (title, id) => region(title).locator(`[data-card=order${id}]`)
    const drag = (id, from, to) => spot(from, id).locator('.bc-title').dragTo(region(to).locator('.cards'))
    const idOf = async garment => (await queue(admin)).find(o => o.garment === garment)?.id
    const shut = async () => { await desk.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' }) }
    // Прямые запросы мастера: ни карточки, ни действий, ни ленты с файлами.
    let shot = null
    const hidden = async id => {
      assert.equal(await byId(master, id), undefined)
      for (const path of ['/stage', '/meetings', '/handover', '/messages']) {
        assert.equal(await post(master, '/orders/' + id + path, { from: 'talk', to: 'work', starts_at: '2031-05-01T15:00', mark: 'receive', uuid: randomUUID(), text: 'х' }), 404, path)
      }
      for (const path of ['', '/messages', ...shot ? [shot] : []]) assert.equal((await master.request.get(base + '/orders/' + id + path)).status(), 404, path)
    }

    const name = 'Согласование ' + tag
    await desk.goto(base + '/orders')
    for (const page of [desk, master]) assert.equal(await page.locator('.adm-top a[href*="vovsuda.com"]').count(), 0)
    await desk.getByRole('link', { name: 'Новый заказ' }).click()
    await sheet.getByText('укажите услугу, изделие, срок, имя клиента, телефон, стоимость').waitFor()
    await sheet.getByLabel('Изделие').fill(name)
    await desk.keyboard.press('Tab')
    await desk.waitForURL(/\/orders\/\d+$/)
    // Карточка осталась той же: фокус в следующем поле, набранное дописывается.
    assert.equal(await desk.evaluate(() => document.activeElement.id), 'o-due')
    await sheet.getByLabel('Стоимость').fill('много')
    await sheet.getByLabel('Стоимость').blur()
    await sheet.getByText('Проверьте сумму').waitFor()
    await sheet.getByLabel('Стоимость').fill('1000')
    assert.equal(await sheet.getByLabel('Первый этап').inputValue(), '500')
    await sheet.getByLabel('Имя и фамилия').fill('Тест Договоров')
    await note(desk, 'Заметки по заказу').fill('Просит скидку ' + tag)
    await shut()
    const id = await idOf(name)
    let order = await byId(admin, id)
    assert.deepEqual([order.stage, order.customer, order.phone, order.due, order.talk.price, order.talk.deposit, order.talk.missing, order.billing.price, order.history.length],
      ['talk', 'Тест Договоров', '', null, 100000, 50000, ['service', 'due', 'phone'], 0, 0])
    await spot('Согласование', id).getByText('Просит скидку ' + tag).waitFor()
    await hidden(id)
    assert(!(await source(master, '/orders')).includes(name) && (await source(admin, '/orders')).includes(name))
    // Не договорились: сразу «Завершённые» без вопросов. Оттуда в работу — только через согласование.
    await drag(id, 'Согласование', 'Завершённые')
    await spot('Завершённые', id).waitFor()
    assert.deepEqual([await spot('Завершённые', id).locator('.stage').innerText(), await desk.locator('.bcard select').count()], ['Отменён', 0])
    await drag(id, 'Завершённые', 'В работе')
    await desk.getByText('Укажите услугу: сначала верните заказ в «Согласование»').waitFor()
    await hidden(id)
    await drag(id, 'Завершённые', 'Согласование')
    await spot('Согласование', id).getByRole('link', { name }).click()
    await sheet.getByLabel('Услуга').selectOption('pattern')
    await sheet.getByLabel('Телефон', { exact: true }).fill('+70000000047')
    await sheet.getByLabel('Почта').fill(payerMail)
    await sheet.getByLabel('Срок').fill('01.07.2031')
    await sheet.getByRole('button', { name: HAND }).click()
    await sheet.getByText('Ждём оплату: этап 1').waitFor()
    order = await byId(admin, id)
    assert.deepEqual([order.stage, order.talk, order.history.map(h => [h.from_stage, h.to_stage]), order.billing.invoice.amount, order.due],
      ['prepay', null, [[null, 'prepay']], 50000, '2031-07-01'])
    assert.deepEqual([(await byId(master, id)).stage, 'talk' in await byId(master, id), 'blocks' in await byId(master, id)], ['prepay', false, false])

    const token = (await master.context().cookies()).find(c => c.name === 'vovsuda_atelier_xsrf_testing')
    const said = await master.request.post(base + '/orders/' + id + '/messages', { headers: { Accept: 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(token.value) },
      multipart: { uuid: randomUUID(), text: 'От мастера ' + tag, 'files[0]': { name: 'ткань.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64') } } })
    shot = (await said.json()).messages[0].files[0].url.split('/orders/' + id)[1]
    assert.equal((await master.request.get(base + '/orders/' + id + shot)).status(), 200)

    // Вернули в согласование: неоплаченный счёт отозван, клиент видит то же, что у заявки. Ленту видит только администратор.
    const mine = async () => (await cabinet(payer)).orders.find(o => o.id === id)
    const talks = async () => (await cabinet(payer)).requests.filter(r => r.id === id && r.sent === null)
    await stage.selectOption({ label: 'Согласование' })
    await sheet.getByRole('button', { name: HAND }).waitFor()
    await sheet.getByRole('region', { name: 'Заметки и фото' }).getByText('От мастера ' + tag).waitFor()
    assert.equal((await billing(id)).invoice, null)
    assert.deepEqual([await mine(), await talks()], [undefined, [{ id, garment: name, service: 'pattern', closed: false, talk: true, sent: null }]])
    const back = await payer.request.get(base + '/kabinet/orders/' + id, { maxRedirects: 0 })
    assert.deepEqual([back.status(), back.headers().location.endsWith('/atelier/kabinet')], [302, true])
    await hidden(id)
    await sheet.getByRole('button', { name: HAND }).click()
    await sheet.getByText('Ждём оплату: этап 1').waitFor()
    // Предоплата учтена: после нового согласования с другой ценой заказ сразу в работе. Номер, история и оплата те же.
    await settle(id)
    assert.equal((await byId(admin, id)).stage, 'work')
    const letters = (await byId(admin, id)).notices.length
    await desk.goto(base + '/orders')
    await drag(id, 'В работе', 'Согласование')
    await spot('Согласование', id).getByRole('link', { name }).click()
    await sheet.getByText('Уже оплачено 500').waitFor()
    assert.equal(await sheet.getByLabel('Первый этап').evaluate(node => node.readOnly), true)
    await sheet.getByLabel('Стоимость').fill('1200')
    await sheet.getByRole('button', { name: HAND }).click()
    await sheet.getByText('Назначьте примерку, когда').waitFor()
    order = await byId(admin, id)
    assert.deepEqual([order.stage, order.billing.price, order.billing.deposit, order.billing.paid, order.notices.length], ['work', 120000, 50000, 50000, letters])
    assert.deepEqual(order.history.slice(-2).map(h => [h.from_stage, h.to_stage]), [['work', 'talk'], ['talk', 'work']])
    assert.equal((await queue(admin)).filter(o => o.garment === name).length, 1)

    // Клиент начал платить: переводить нельзя, причина словами.
    await go(id, 'ready', 'payment')
    const bill67 = (await billing(id)).invoice
    assert.equal(bill67.amount, 70000)
    assert.equal(await post(payer, '/kabinet/orders/' + id + '/pay', { invoice: bill67.id, terms: true }), 302)
    for (const to of ['talk', 'work']) assert.equal(await post(admin, '/orders/' + id + '/stage', { from: 'payment', to }), 422)
    assert.match((await byId(admin, id)).blocks.talk, /оплат/i)
    kassa.finish(kassa.payments.at(-1))
    assert.equal(await webhook({ id: kassa.payments.at(-1).id }), 200)
    // Готовое и оплаченное: спрашиваем, выдано или отменено. Выданный заказ администратор открывает снова.
    await desk.goto(base + '/orders/' + id)
    await stage.selectOption({ label: 'Завершённые' })
    const ask = desk.getByRole('dialog', { name: 'Как завершаем заказ?' })
    assert.deepEqual(await ask.getByRole('button').allTextContents(), ['Изделие выдано', 'Заказ отменён'])
    await ask.getByRole('button', { name: 'Изделие выдано' }).click()
    await desk.waitForFunction(() => document.querySelector('.acard select.stage')?.selectedOptions[0].label === 'Выдано')
    await stage.selectOption({ label: 'В работе' })
    await until(async () => (await byId(admin, id)).stage === 'work')
    assert.equal((await byId(admin, id)).handover.state, null)
    // Заказ в работе: отмена с причиной, из окна можно выйти.
    await stage.selectOption({ label: 'Завершённые' })
    const why = desk.getByRole('dialog', { name: 'Почему отменяем заказ?' })
    await why.getByRole('button', { name: 'Не отменять' }).click()
    assert.deepEqual([await stage.inputValue(), (await byId(admin, id)).cancelled], ['work', false])
    await stage.selectOption({ label: 'Завершённые' })
    await why.getByLabel('Причина отмены').fill('Клиент передумал')
    await why.getByRole('button', { name: 'Отменить заказ' }).click()
    await sheet.getByText('Причина: Клиент передумал').waitFor()
    assert.equal((await mine()).status, 'cancelled')

    // Перенос: колонки, заголовки и карточки остаются на месте и того же цвета, под карточкой только рамка. Прежнее место бледное, карточка у курсора — нет.
    await desk.goto(base + '/orders')
    await desk.getByLabel('Поиск').fill(name)
    const look = () => desk.locator('.col').evaluateAll(list => list.map(node => {
      const box = node.getBoundingClientRect(), style = getComputedStyle(node), inner = getComputedStyle(node.querySelector('.cards'))
      const parts = [...node.querySelectorAll('h2, .bcard')].map(part => { const at = part.getBoundingClientRect(); return [at.x, at.y, at.width, at.height] })
      return [box.x, box.y, box.width, box.height, style.opacity, style.backgroundColor, inner.backgroundColor, inner.outlineStyle, inner.padding, ...parts].join()
    }))
    const solid = node => { const box = node.getBoundingClientRect(); return [getComputedStyle(node).opacity, box.width, box.height] }
    const calm = await look()
    const [, ...size] = await spot('Завершённые', id).evaluate(solid)
    await spot('Завершённые', id).locator('.bc-title').hover()
    await desk.mouse.down()
    for (const title of ['Готово к выдаче', 'В работе']) {
      const box = await region(title).boundingBox()
      await desk.mouse.move(box.x + 40, box.y + 200, { steps: 6 })
      await desk.waitForFunction(title => document.querySelector('.col.target')?.getAttribute('aria-label') === title, title)
      assert.deepEqual([await look(), await desk.locator('.col.target').count(), await region(title).evaluate(node => getComputedStyle(node).outlineWidth)], [calm, 1, '1px'])
      assert.deepEqual([await desk.locator('.carried .bcard').evaluate(solid), await spot('Завершённые', id).evaluate(solid)], [['1', ...size], ['0.4', ...size]])
    }
    await desk.keyboard.press('Escape')
    await desk.mouse.up()
    assert.equal(await desk.locator('.col.target, .carried').count(), 0)
    await desk.getByLabel('Поиск').fill('')
    assert.equal(await desk.getByText('Пусто', { exact: true }).count(), 0)

    // Телефон: карточка согласования не шире экрана. Недописанный заказ остаётся в базе: на нём проверяется откат миграции.
    assert.equal(await post(admin, '/orders/talk', { uuid: randomUUID(), garment: 'Черновик ' + tag, price: '1,5', phone: 'нет' }), 200)
    const rough = await byId(admin, await idOf('Черновик ' + tag))
    assert.deepEqual([rough.talk.price, rough.phone, rough.talk.missing], [150, '', ['service', 'due', 'customer', 'phone']])
    assert.equal(await post(admin, '/orders/talk', { uuid: randomUUID(), garment: '' }), 200)
    assert.equal(await post(master, '/orders/talk', { uuid: randomUUID(), garment: 'Мастер' }), 403)
    for (const width of [1482, 1024, 768, 390, 360]) {
      await desk.setViewportSize({ width, height: 760 })
      await desk.goto(base + '/orders/' + rough.id)
      assert(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'согласование, ширина ' + width)
    }
    await desk.context().close()
  }
  {
    // #70: «Заметки и фото» — лента администратора и мастера в карточке заказа.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
    const photo = (name = 'рукав.png', buffer = png, mimeType = 'image/png') => ({ name, mimeType, buffer })
    const make = async (garment, email) => {
      assert.equal(await post(admin, '/orders', { customer: 'Тест Заметкин', phone: '+70000000070', email, garment, service: 'repair', due: '2031-07-01', price: '1000', deposit: '0' }), 302)
      return (await queue(admin)).find(o => o.garment === garment).id
    }
    const name = 'Заметки ' + tag, id = await make(name, payerMail), other = await make('Другой заказ ' + tag, null)
    const path = '/orders/' + id + '/messages'
    const feed = async page => (await (await page.request.get(base + path)).json()).messages
    const say = async (page, { files = [], uuid = randomUUID(), to = path, ...fields } = {}) => {
      const token = (await page.context().cookies()).find(c => c.name === 'vovsuda_atelier_xsrf_testing')
      const multipart = { uuid, ...fields }
      files.forEach((file, i) => { multipart[`files[${i}]`] = file })
      return (await page.request.post(base + to, { multipart, maxRedirects: 0,
        headers: { Accept: 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(token.value) } })).status()
    }
    const root = 'storage/app/private/orders'
    const onDisk = () => existsSync(root) ? readdirSync(root, { recursive: true }).filter(file => file.endsWith('.png')).length : 0
    const before = onDisk()

    // Телефон мастера: текст в две строки и фото, камера отдельной кнопкой. Двойное нажатие отправляет один раз.
    const phone = await (await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true,
      storageState: await master.context().storageState() })).newPage()
    phone.setDefaultTimeout(6500)
    phone.on('pageerror', console.error)
    await phone.goto(base + '/orders/' + id)
    const block = page => page.getByRole('region', { name: 'Заметки и фото' })
    const field = page => block(page).getByLabel('Сообщение', { exact: false }).and(page.locator('textarea'))
    const submit = page => block(page).getByRole('button', { name: 'Отправить' })
    assert.equal(await block(phone).getByText('суммы').count(), 0)
    assert(await submit(phone).isDisabled())
    assert.deepEqual(await phone.getByLabel('Снимок с камеры').evaluate(node => [node.getAttribute('capture'), node.accept, node.multiple]),
      ['environment', 'image/jpeg,image/png,image/webp', false])
    await field(phone).fill('Подкладка тянет\n' + inner)
    await phone.getByLabel('Фото к сообщению').setInputFiles([photo('мерки.pdf', Buffer.from('%PDF-1.4'), 'application/pdf')])
    await block(phone).getByText('подходят только JPG, PNG и WebP').waitFor()
    await phone.getByLabel('Фото к сообщению').setInputFiles([photo(), photo('лишнее.png')])
    await phone.getByRole('button', { name: 'Убрать лишнее.png' }).click()
    await phone.getByLabel('Снимок с камеры').setInputFiles([photo('image.png')])
    assert.equal(await block(phone).locator('.thumbs li').count(), 2)
    await submit(phone).evaluate(node => { node.click(); node.click(); node.form.requestSubmit() })
    await block(phone).getByRole('listitem').getByText(inner).waitFor()
    assert.deepEqual([await field(phone).inputValue(), await block(phone).locator('.thumbs').count()], ['', 0])
    let list = await feed(master)
    assert.deepEqual(list.map(m => [m.author, m.mine, m.deleted, m.text, m.files.map(f => f.name)]),
      [['Мастер (демо)', true, false, 'Подкладка тянет\n' + inner, ['рукав.png', 'image.png']]])
    assert.equal(onDisk(), before + 2)
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await block(phone).getByRole('button', { name: 'Открыть рукав.png' }).click()
    await phone.getByRole('dialog', { name: 'рукав.png' }).getByRole('button', { name: 'Закрыть' }).click()

    // Карточка администратора: новое появляется само, набранное остаётся, перед закрытием спрашиваем.
    const desk = await (await browser.newContext({ viewport: { width: 1482, height: 760 }, locale: 'en-US',
      storageState: await admin.context().storageState() })).newPage()
    desk.setDefaultTimeout(6500)
    desk.on('pageerror', console.error)
    await desk.clock.install()
    await desk.goto(base + '/orders/' + id)
    const item = text => block(desk).getByRole('listitem').filter({ hasText: text })
    await item(inner).getByText('Мастер (демо)').waitFor()
    assert.equal(await item(inner).getByRole('button', { name: 'Удалить' }).count(), 0)
    assert(!/[AP]M|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/.test(await block(desk).innerText()))
    await block(desk).getByText('мастер видит всё, суммы не пишите').waitFor()
    await field(desk).fill('Черновик')
    assert.equal(await say(master, { text: 'Второе' }), 200)
    await desk.clock.runFor(21000)
    await item('Второе').waitFor()
    assert.equal(await field(desk).inputValue(), 'Черновик')
    desk.once('dialog', dialog => dialog.dismiss())
    await desk.getByRole('link', { name: 'Закрыть карточку' }).click()
    assert.equal(desk.url(), base + '/orders/' + id)

    // Связь пропала: текст и фото на месте. Ответ потерялся — сообщение одно, поле очищается само.
    await desk.getByLabel('Фото к сообщению').setInputFiles([photo('скрин.png')])
    await desk.route('**/messages', route => route.abort(), { times: 1 })
    await submit(desk).click()
    await block(desk).getByText('Не отправилось. Проверьте связь').waitFor()
    assert.deepEqual([await field(desk).inputValue(), await block(desk).locator('.thumbs li').count(), (await feed(admin)).length], ['Черновик', 1, 2])
    await desk.route('**/messages', async route => { await route.fetch(); await route.abort() }, { times: 1 })
    await submit(desk).click()
    await block(desk).getByText('Не отправилось. Проверьте связь').waitFor()
    await submit(desk).click()
    await item('Черновик').waitFor()
    assert.deepEqual([await field(desk).inputValue(), await block(desk).locator('.thumbs').count(), (await feed(admin)).length], ['', 0, 3])
    await field(desk).fill('Дошло')
    await desk.route('**/messages', async route => { await route.fetch(); await route.abort() }, { times: 1 })
    await submit(desk).click()
    await block(desk).getByText('Не отправилось. Проверьте связь').waitFor()
    await desk.clock.runFor(21000)
    await item('Дошло').waitFor()
    assert.deepEqual([await field(desk).inputValue(), (await feed(admin)).length], ['', 4])

    // Удаляет только автор и только своё: остаётся отметка, файл стирается.
    list = await feed(admin)
    const draft = list.find(m => m.text === 'Черновик'), first = list[0], shot = draft.files[0].url.slice('/atelier'.length)
    assert.deepEqual([first.mine, first.uuid, draft.author], [false, null, 'Администратор (демо)'])
    const image = await master.request.get(base + shot)
    assert.deepEqual([image.status(), image.headers()['content-type'], image.headers()['x-content-type-options'], image.headers()['cache-control'].includes('no-store')],
      [200, 'image/png', 'nosniff', true])
    assert.equal((await master.request.get(base + shot.replace('/orders/' + id, '/orders/' + other))).status(), 404)
    assert.equal(await post(master, path + '/' + draft.id + '/delete', {}), 403)
    assert.equal(await post(admin, path + '/' + first.id + '/delete', {}), 403)
    assert.equal(await post(admin, '/orders/' + other + '/messages/' + draft.id + '/delete', {}), 404)
    assert.equal(onDisk(), before + 3)
    desk.once('dialog', dialog => dialog.accept())
    await item('Черновик').getByRole('button', { name: 'Удалить' }).click()
    await item('Сообщение удалено').waitFor()
    assert.equal(await post(admin, path + '/' + draft.id + '/delete', {}), 200)
    assert.equal(onDisk(), before + 2)
    assert.equal((await admin.request.get(base + shot)).status(), 404)
    list = await feed(master)
    assert.deepEqual(list.map(m => [m.text, m.deleted, m.files.length]),
      [['Подкладка тянет\n' + inner, false, 2], ['Второе', false, 0], [null, true, 0], ['Дошло', false, 0]])
    assert.deepEqual(Object.keys(list[0]).sort(), ['author', 'created_at', 'deleted', 'files', 'id', 'mine', 'text', 'uuid'])

    // Проверки на сервере: пустое, длинное, лишний, поддельный и неподходящий файл, чужой и повторный ключ.
    const uuid = randomUUID()
    for (const bad of [{}, { text: '  ' }, { text: 'я'.repeat(2001) }, { text: 'х', uuid: 'нет' }, { files: Array.from({ length: 6 }, () => photo()) },
      { files: [photo('photo.png', Buffer.from('<?php echo 1;'))] }, { files: [photo('a.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf')] }]) {
      assert.equal(await say(admin, bad), 422, JSON.stringify(bad).slice(0, 80))
    }
    assert.equal(await say(admin, { text: 'я'.repeat(1999) + '\n', uuid }), 200)
    assert.deepEqual(await Promise.all([say(admin, { text: 'Повтор', uuid }), say(admin, { text: 'Повтор', uuid })]), [200, 200])
    assert.equal(await say(master, { text: 'Чужой ключ', uuid }), 422)
    assert.equal((await feed(admin)).length, 5)
    assert.equal(onDisk(), before + 2)
    assert.equal((await master.request.post(base + path)).status(), 419)

    // После отмены заказа ленту можно читать и дописывать.
    assert.equal(await post(admin, '/orders/' + id + '/cancel', { reason: 'Проверка ленты' }), 302)
    assert.equal(await say(master, { files: [photo()] }), 200)
    assert.deepEqual((await feed(admin)).at(-1).files.map(f => f.name), ['рукав.png'])

    // Гость и клиент заказа не видят ни ленты, ни файлов.
    const guest = await browser.newContext(), file = first.files[0].url.slice('/atelier'.length)
    for (const request of [guest.request, payer.request]) {
      assert.equal((await request.get(base + path, { headers: { Accept: 'application/json' } })).status(), 401)
      assert.equal((await request.get(base + file, { maxRedirects: 0 })).status(), 302)
    }
    await guest.close()
    assert((await cabinet(payer)).orders.some(o => o.id === id))
    for (const url of ['/kabinet', '/kabinet/orders/' + id]) assert(!/inner-|messages|рукав|Заметкин/.test(await (await payer.request.get(base + url)).text()), url)
    // В данные рабочего места лента не входит: её получает только открытая карточка.
    assert(!(await (await admin.request.get(base + '/orders/' + id)).text()).includes(inner))
    assert.equal((await master.request.get(base + '/orders/999999/messages')).status(), 404)

    // Вход закончился: текст остаётся, страница объясняет, что делать.
    await field(phone).fill('Не терять')
    await phone.context().clearCookies()
    await submit(phone).click()
    await block(phone).getByText('Вход закончился').first().waitFor()
    assert.equal(await field(phone).inputValue(), 'Не терять')
    await phone.context().close()
    await desk.context().close()
  }
  }

  if (part('cabinet')) {
  // #8: кабинет клиентки — вход по коду из письма, свои заказы, оплаты и встречи, изоляция от чужих и от сотрудников.
  const mine = 'klientka-' + tag + '@example.test'
  const stranger = 'drugaya-' + tag + '@example.test'
  const third = 'tretya-' + tag + '@example.test'
  const own = 'Кабинетное платье ' + tag
  for (const [garment, email] of [[own, mine.toUpperCase()], [own + ' чужое', stranger], [own + ' третье', third]]) {
    assert.equal(await post(admin, '/orders', { customer: 'Клиентка Кабинетова', phone: '+70000000011', email, garment,
      service: 'pattern', due: '2031-07-01', price: '20000', deposit: '10000', notes: 'Секретная заметка ' + tag }), 302)
  }
  const ownOrder = (await queue(admin)).find(o => o.garment === own)
  const otherOrder = (await queue(admin)).find(o => o.garment === own + ' чужое')
  assert.equal(ownOrder.email, mine)
  await go(otherOrder.id, 'work')
  assert.equal(await post(admin, '/orders/' + otherOrder.id + '/meetings', { starts_at: '2031-06-11T12:00' }), 302)

  const client = await fresh()
  await askCode(client, ' ' + mine.toUpperCase() + ' ')
  assert(await client.getByRole('button', { name: /Отправить код ещё раз через/ }).isDisabled())
  const code = await codeOf(mine, 1)
  assert.equal(mails(stranger).length, 0)
  await client.getByLabel('Код из письма').fill(wrong(code))
  await client.getByRole('button', { name: 'Войти' }).click()
  await client.getByText('Неверный или устаревший код').waitFor()
  await client.getByLabel('Код из письма').fill(code)
  await client.getByRole('button', { name: 'Войти' }).click()
  await client.getByRole('heading', { name: own }).waitFor()
  assert(await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  let mineProps = await cabinet(client)
  assert.equal(mineProps.email, mine)
  assert.deepEqual(mineProps.orders.map(o => o.garment), [own])
  let view = mineProps.orders[0]
  assert.deepEqual(Object.keys(view).sort(), ['balance', 'cancelled', 'delivery', 'deposit', 'due', 'garment', 'handover_method',
    'id', 'invoice', 'meetings', 'paid', 'payments', 'photo', 'price', 'refunds', 'service', 'split', 'status', 'terms', 'terms_at'])
  assert.deepEqual([view.status, view.price, view.deposit, view.paid, view.balance, view.payments.length, view.invoice, view.terms_at],
    ['prepay', 2000000, 1000000, 0, 2000000, 0, { id: ownOrder.billing.invoice.id, title: 'Этап 1: материалы, лекала и раскрой', amount: 1000000, delivery: 0, started: false }, null])
  assert.deepEqual(view.meetings, [])
  await client.getByText('Ждём предоплату', { exact: true }).waitFor()
  // Заказ открывается по своему адресу, чужой — 404.
  await client.getByRole('link', { name: own }).click()
  await client.waitForURL(base + '/kabinet/orders/' + ownOrder.id)
  await client.getByText('Счёт. Этап 1', { exact: false }).waitFor()
  assert.equal((await client.request.get(base + '/kabinet/orders/' + otherOrder.id)).status(), 404)
  const missing = await (await client.request.get(base + '/kabinet/orders/' + otherOrder.id)).text()
  assert(missing.includes('<h1>Страница не найдена</h1>') && missing.includes('href="/atelier/kabinet">К моим заказам'))
  assert.equal((await client.request.get(base + '/kabinet/orders/' + otherOrder.id + '/photo')).status(), 404)
  assert.equal((await client.request.get(base + '/kabinet/orders/' + ownOrder.id + '/photo')).status(), 404)
  const orderPage = await (await client.request.get(base + '/kabinet/orders/' + ownOrder.id)).text()
  for (const text of [JSON.stringify(mineProps), orderPage, await (await client.request.get(base + '/kabinet')).text()]) {
    assert(!/Секретная|atelier\.test|\+700|drugaya|tretya|uuid|notes|stage/.test(text), text.slice(0, 200))
  }

  {
    // #11: счёт, условия, отказ карты, оплата, повторные уведомления.
    const id = ownOrder.id, payPath = '/kabinet/orders/' + id + '/pay'
    const mineOrder = async () => (await cabinet(client)).orders[0]
    // Счёт ушёл сам. Отозвать его и выставить снова можно вручную.
    assert.deepEqual([(await billing(id)).offer, (await billing(id)).invoice.kind], [null, 'stage1'])
    assert.equal(await post(admin, '/orders/' + id + '/invoices/' + (await billing(id)).invoice.id + '/revoke', {}), 302)
    const offer = (await billing(id)).offer
    assert.deepEqual(offer, { kind: 'stage1', work: 1000000 })
    assert.equal(await post(admin, '/orders/' + id + '/invoices', { kind: 'stage1', work: 999999, delivery: '0' }), 422)
    assert.equal(await post(admin, '/orders/' + id + '/invoices', { kind: 'stage2', work: 1000000, delivery: '0' }), 422)
    assert.equal(await bill(id), 302)
    assert.equal(await post(admin, '/orders/' + id + '/invoices', { ...offer, delivery: '0' }), 302)
    const first = (await billing(id)).invoice
    // Без согласия с условиями, по чужому счёту и без входа платёж не создаётся.
    const created = kassa.payments.length
    assert.equal(await post(client, payPath, { invoice: first.id }), 422)
    assert.equal(await post(client, payPath, { invoice: first.id + 1000, terms: true }), 422)
    assert.equal(await post(payer, payPath, { invoice: first.id, terms: true }), 404)
    assert.equal(kassa.payments.length, created)
    // Ответ ЮKassa потерян: повтор идёт с тем же ключом и второй платёж не создаёт.
    kassa.fault = 'lost'
    assert.equal(await post(client, payPath, { invoice: first.id, terms: true }), 422)
    kassa.fault = null
    assert.equal((await mineOrder()).invoice.started, false)
    await client.goto(base + '/kabinet/orders/' + id)
    await client.getByText('Условия заказа, подтверждены', { exact: false }).waitFor()
    assert(await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await client.getByRole('button', { name: /^Оплатить/ }).click()
    await client.getByRole('heading', { name: 'Оплата 10000.00' }).waitFor()
    assert.equal(kassa.payments.length, created + 1)
    // Пока клиентка платит, счёт не отзывается и заказ не отменяется. Повторное нажатие ведёт на тот же платёж.
    assert.equal((await billing(id)).invoice.paying, true)
    assert.equal(await post(admin, '/orders/' + id + '/invoices/' + first.id + '/revoke', {}), 422)
    assert.equal(await post(admin, '/orders/' + id + '/cancel', { reason: 'Передумала' }), 422)
    assert.equal(await post(client, payPath, { invoice: first.id }), 302)
    assert.equal(kassa.payments.length, created + 1)
    // Уведомлению не верим: ЮKassa говорит «не оплачен», и остаток не меняется.
    assert.equal(await webhook({ id: kassa.payments.at(-1).id, status: 'succeeded', paid: true }), 200)
    assert.equal((await mineOrder()).balance, 2000000)
    // Клиентка ушла со страницы, не заплатив: пока идёт проверка, кнопка ведёт на тот же платёж.
    const back = await (await client.request.get(base + '/oplata')).text()
    assert(back.includes('<h1>Возвращаемся в кабинет</h1>') && back.includes('href="/atelier/kabinet?oplata=1">Открыть кабинет'))
    await client.goto(base + '/oplata')
    await client.waitForURL(base + '/kabinet/orders/' + id + '**')
    await client.getByRole('button', { name: /^Продолжить оплату/ }).click()
    await client.getByRole('heading', { name: 'Оплата 10000.00' }).waitFor()
    assert.equal(kassa.payments.length, created + 1)
    // Срок платежа истёк: вход в кабинет не теряется, остаток прежний, можно заплатить снова.
    await client.getByRole('link', { name: 'Срок истёк' }).click()
    await client.waitForURL(base + '/kabinet**')
    await client.getByRole('button', { name: /^Оплатить/ }).waitFor()
    assert.deepEqual([(await mineOrder()).balance, (await mineOrder()).payments], [2000000, []])
    await client.getByRole('button', { name: /^Оплатить/ }).click()
    await client.getByRole('link', { name: 'Заплатить' }).click()
    await client.waitForURL(base + '/kabinet**')
    await client.getByText('Счёт. Этап 1', { exact: false }).waitFor({ state: 'detached' })
    assert.equal(kassa.payments.length, created + 2)
    const done = kassa.payments.at(-1)
    for (let i = 0; i < 3; i++) assert.equal(await webhook(done), 200)
    assert.equal(await webhook({ id: randomUUID() }), 200)
    assert.equal(await webhook({ id: ['x'] }), 200)
    const after = await mineOrder()
    assert.deepEqual([after.paid, after.balance, after.payments.length, after.invoice, after.status], [1000000, 1000000, 1, null, 'work'])
    assert.equal(await post(client, payPath, { invoice: first.id }), 422)

    // Цена выросла: первый этап прежний, условия нужно подтвердить заново.
    assert.equal(await post(admin, '/orders/' + id + '/price', { price: '22000', deposit: '11000' }), 422)
    assert.equal(await post(admin, '/orders/' + id + '/price', { price: '22000', deposit: '10000' }), 302)
    assert.equal((await billing(id)).terms_at, null)
    await go(id, 'ready')
    assert.equal((await mineOrder()).status, 'ready')
    await go(id, 'payment')
    assert.equal((await mineOrder()).status, 'payment')
    await client.goto(base + '/kabinet')
    await client.getByText('Оплатите счёт: 12').waitFor()
    await client.getByRole('link', { name: own }).click()
    await client.getByText('Согласен(на) с условиями').click()
    await client.getByRole('button', { name: /^Оплатить/ }).click()
    await client.getByRole('heading', { name: 'Оплата 12000.00' }).waitFor()
    // Клиентка закрыла страницу, уведомление не дошло: оплату находит задание cron.
    kassa.finish(kassa.payments.at(-1))
    kassa.fault = 'down'
    assert.equal(await webhook(kassa.payments.at(-1)), 503)
    kassa.fault = null
    await promisify(execFile)('php', ['artisan', 'atelier:payments'], { env })
    assert.deepEqual([(await mineOrder()).paid, (await mineOrder()).balance, (await mineOrder()).status], [2200000, 0, 'paid'])
    await client.goto(base + '/kabinet/orders/' + id)
    await client.getByText('Оплачено, можно забрать', { exact: true }).waitFor()
    // Нашли недочёт после оплаты: вернули в работу, оплата сохранилась, нужна ещё примерка.
    await go(id, 'work')
    assert.equal(await post(admin, '/orders/' + id + '/meetings', { starts_at: '2031-06-10T12:00' }), 302)
    view = await mineOrder()
    assert.deepEqual([view.status, view.balance, view.meetings.map(m => [m.status, m.n, m.actions])],
      ['fitting', 0, [['proposed', 1, ['confirm', 'request']]]])
    await client.goto(base + '/kabinet/orders/' + id)
    await client.getByText('Первая примерка — ателье предлагает время').waitFor()
    assert(await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    // Отмена: счёт отозван, работа закрыта, вещь отдают без оплаты, ошибочную отмену можно вернуть.
    const dropped = await crmless('Отмена')
    await go(dropped, 'payment')
    const open11 = (await billing(dropped)).invoice.id
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: '' }), 422)
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: 'Отказ от ремонта' }), 302)
    assert.equal(await post(payer, '/kabinet/orders/' + dropped + '/pay', { invoice: open11 }), 422)
    let gone = await byId(admin, dropped)
    assert.deepEqual([gone.cancelled, gone.moves, gone.billing.invoice, gone.billing.offer, gone.billing.cancel.reason, gone.handover.marks],
      [true, ['talk', 'work', 'fitting', 'ready', 'payment'], null, null, 'Отказ от ремонта', ['issue', 'receive']])
    assert.equal((await cabinet(payer)).orders.find(o => o.id === dropped).status, 'cancelled')
    assert.equal(await post(admin, '/orders/' + dropped + '/stage', { from: 'done', to: 'payment' }), 302)
    assert.deepEqual((await byId(admin, dropped)).handover.marks, ['receive'])
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: 'Отказ от ремонта' }), 302)
    assert.equal(await post(master, '/orders/' + dropped + '/handover', { mark: 'issue' }), 302)
    // Из «Завершённых» администратор возвращает и выданный заказ, мастер — нет.
    assert.equal(await post(master, '/orders/' + dropped + '/stage', { from: 'done', to: 'work' }), 422)
    assert.equal(await post(admin, '/orders/' + dropped + '/stage', { from: 'done', to: 'work' }), 302)
    gone = await byId(admin, dropped)
    assert.deepEqual([gone.cancelled, gone.handover.state, gone.stage, gone.history.at(-1).from_stage], [false, null, 'work', 'done'])
  }

  await client.getByRole('button', { name: 'Подтвердить' }).click()
  await until(async () => (await cabinet(client)).orders[0].meetings[0].status === 'confirmed')
  await client.getByText('Готово — ждём вас', { exact: false }).waitFor()
  const calendar = client.waitForEvent('download')
  await client.getByRole('button', { name: 'Добавить в календарь' }).click()
  assert.match(readFileSync(await (await calendar).path(), 'utf8'), /DTSTART:20310610T090000Z\r\n/)
  await client.getByRole('button', { name: 'Не получится прийти' }).click()
  await client.getByLabel('Когда вам удобно').fill('Лучше вечером в будни')
  await client.getByRole('button', { name: 'Попросить перенос' }).click()
  await client.getByText('Ваше пожелание: «Лучше вечером в будни»', { exact: false }).waitFor()
  assert(await client.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const answered = await byId(admin, ownOrder.id)
  assert.equal(answered.attention, 'reschedule')
  assert.deepEqual(answered.meetings[0].history.map(h => [h.from, h.to, h.note, h.author]), [
    [null, 'proposed', null, 'admin@atelier.test'], ['proposed', 'confirmed', null, 'клиент'],
    ['confirmed', 'reschedule', 'Лучше вечером в будни', 'клиент'],
  ])
  assert.deepEqual((await cabinet(client)).orders[0].meetings[0].actions, [])

  // Чужой заказ, чужая встреча, действия сотрудников и маршруты сотрудников клиентке недоступны.
  const otherMeeting = (await byId(admin, otherOrder.id)).meetings[0]
  const mineMeeting = '/kabinet/orders/' + ownOrder.id + '/meetings/'
  assert.equal(await post(client, '/kabinet/orders/' + otherOrder.id + '/meetings/' + otherMeeting.id, { action: 'confirm', from: 'proposed' }), 404)
  assert.equal(await post(client, mineMeeting + otherMeeting.id, { action: 'confirm', from: 'proposed' }), 404)
  assert.equal(await post(client, mineMeeting + view.meetings[0].id, { action: 'held', from: 'reschedule' }), 422)
  assert.equal(await post(client, mineMeeting + view.meetings[0].id, { action: 'confirm', from: 'reschedule' }), 422)
  assert.equal(await post(client, mineMeeting + view.meetings[0].id, { action: 'request', from: 'confirmed', note: 'Ещё' }), 302)
  assert.equal((await byId(admin, ownOrder.id)).meetings[0].history.length, 3)
  assert.equal(await post(client, '/orders/' + ownOrder.id + '/invoices', { kind: 'stage2', work: 1, delivery: '0' }), 401)
  assert.equal((await client.request.get(base + '/orders', { maxRedirects: 0 })).status(), 302)
  assert.equal((await byId(admin, otherOrder.id)).meetings[0].status, 'proposed')
  assert.equal(await cabinet(admin), 302)
  assert.equal(await post(master, '/orders/' + ownOrder.id + '/email', { email: stranger }), 403)

  // Смена почты в заказе сразу меняет, кто его видит; смены пишутся в историю.
  assert.equal(await post(admin, '/orders/' + ownOrder.id + '/email', { email: third }), 302)
  assert.deepEqual((await cabinet(client)).orders, [])
  assert.equal(await post(client, mineMeeting + view.meetings[0].id, { action: 'confirm', from: 'reschedule' }), 404)
  assert.equal(await post(admin, '/orders/' + ownOrder.id + '/email', { email: mine.toUpperCase() }), 302)
  assert.equal(await post(admin, '/orders/' + ownOrder.id + '/email', { email: mine }), 302)
  assert.deepEqual((await byId(admin, ownOrder.id)).email_history.map(h => [h.from, h.to, h.author]),
    [[mine, third, 'admin@atelier.test'], [third, mine, 'admin@atelier.test']])
  assert.equal((await cabinet(client)).orders.length, 1)

  // Пять неверных попыток гасят код; новый код не чаще раза в минуту; на чужую почту без заказа письма нет.
  const guess = await fresh()
  await askCode(guess, third)
  const thirdCode = await codeOf(third, 1)
  for (let i = 0; i < 5; i++) assert.equal(await post(guess, '/kabinet/vhod', { code: wrong(thirdCode) }), 302)
  assert.equal(await post(guess, '/kabinet/vhod', { code: thirdCode }), 302)
  assert.equal(await cabinet(guess), 302)
  assert.equal(await post(guess, '/kabinet/kod', { email: third }), 302)
  assert.equal(mails(third).length, 1)
  const nobody = 'nobody-' + tag + '@example.test'
  for (let i = 0; i < 5; i++) assert.equal(await post(guess, '/kabinet/kod', { email: nobody }), 302)
  const login8 = async page => (await (await page.request.get(base + '/kabinet/vhod', { headers: { 'X-Inertia': 'true' } })).json()).props
  assert.deepEqual([(await login8(guess)).pending, (await login8(guess)).errors.email], [nobody, undefined])
  assert.equal(await post(guess, '/kabinet/kod', { email: nobody }), 302)
  assert.match((await login8(guess)).errors.email, /^Слишком много запросов/)
  assert.equal(mails(nobody).length, 0)
  await guess.context().close()

  // Выход: прежняя cookie не действует, использованный код повторно не впускает.
  const clientCookies = await client.context().cookies()
  await client.getByRole('link', { name: 'Все заказы' }).click()
  await client.getByRole('button', { name: 'Выйти' }).click()
  await client.getByRole('button', { name: 'Получить код' }).waitFor()
  assert.equal(await cabinet(client), 302)
  const replayClient = await browser.newContext()
  await replayClient.addCookies(clientCookies)
  assert.equal((await replayClient.request.get(base + '/kabinet', { maxRedirects: 0 })).status(), 302)
  await replayClient.close()
  assert.equal(await post(client, '/kabinet/kod', { email: mine }), 302)
  assert.equal(await post(client, '/kabinet/vhod', { code }), 302)
  assert.equal(await cabinet(client), 302)
  assert.equal(mails(mine).length, 1)
  await client.context().close()

  {
    // #81: оплата по ссылке из письма без входа.
    const garment = 'Платье по ссылке ' + tag, customer = 'Секретная Ссылкина', email = 'ssylka-' + tag + '@example.test'
    assert.equal(await post(admin, '/orders', { customer, phone: '+70000000081', email, garment, service: 'pattern',
      due: '2031-08-01', price: '20000', deposit: '10000', notes: 'Секретная заметка' }), 302)
    const id = (await queue(admin)).find(o => o.garment === garment).id
    const linkIn = (to, index = -1) => qp(mails(to).at(index)).match(/\/atelier(\/oplata\/[A-Za-z0-9]{48})\s/)?.[1]
    const plain = text => text.replace(/\u00a0/g, ' ')
    await notify(later())
    const link = linkIn(email)
    assert(link, qp(mails(email).at(-1)))

    // Открытие ничего не создаёт, cookie не ставит и личного не показывает.
    const created = kassa.payments.length, asked = kassa.log.length
    for (const query of ['', '?itog=1']) {
      const seen = await fetch(base + link + query), html = plain(await seen.text())
      assert.equal(seen.status, 200)
      assert.deepEqual([seen.headers.get('set-cookie'), seen.headers.get('referrer-policy'), seen.headers.get('x-robots-tag')],
        [null, 'no-referrer', 'noindex, nofollow'])
      assert(seen.headers.get('cache-control').includes('no-store'))
      assert(html.includes('Заказ № ' + id) && html.includes(garment) && html.includes('10 000 ₽') && html.includes('Условия заказа'))
      assert(!html.includes(email) && !/Секретная|0000081|data-page|2031/.test(html), html)
    }
    assert.deepEqual([kassa.payments.length, kassa.log.length, (await billing(id)).terms_at, (await billing(id)).invoice.paying], [created, asked, null, false])
    // Неверная ссылка и ссылка в другом регистре — 404.
    const swapped = link.replace(/[A-Za-z0-9]{48}$/, t => t.replace(/[a-z]/i, c => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
    for (const bad of ['/oplata/' + 'x'.repeat(48), swapped, link + 'a']) assert.equal((await fetch(base + bad)).status, 404)

    const send = (path, fields) => fetch(base + path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual' })
    // Без согласия и по чужому счёту оплата не начинается.
    const first = (await billing(id)).invoice.id
    const refused = await send(link, { invoice: first })
    assert.deepEqual([refused.status, (await refused.text()).includes('Подтвердите условия заказа')], [422, true])
    const foreign = await crmless('Чужой счёт')
    await go(foreign, 'payment')
    assert.equal((await send(link, { invoice: (await billing(foreign)).invoice.id, terms: 1 })).status, 422)
    // Цена изменилась, пока страница была открыта: платежа и согласия нет, видна новая сумма.
    const guest = await fresh()
    await guest.setViewportSize({ width: 360, height: 800 })
    await guest.goto(base + link)
    await guest.getByText('Согласен(на) с условиями').click()
    assert.equal(await post(admin, '/orders/' + id + '/price', { price: '30000', deposit: '15000' }), 302)
    await guest.getByRole('button', { name: /^Оплатить 10/ }).click()
    await guest.getByText('Счёт изменился. Проверьте сумму').waitFor()
    await guest.getByRole('button', { name: /^Оплатить 15/ }).waitFor()
    assert.deepEqual([kassa.payments.length, (await billing(id)).terms_at], [created, null])
    assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    // Полный путь без входа: условия, ЮKassa, возврат на ту же страницу, итог.
    await guest.getByText('Согласен(на) с условиями').click()
    await guest.getByRole('button', { name: /^Оплатить/ }).click()
    await guest.getByRole('heading', { name: 'Оплата 15000.00' }).waitFor()
    assert.equal(kassa.payments.length, created + 1)
    assert((await billing(id)).terms_at)
    // Ушли, не заплатив: можно продолжить тот же платёж.
    await guest.goto(base + link)
    await guest.getByText('Оплата уже начата').waitFor()
    await guest.getByRole('button', { name: /^Продолжить оплату/ }).click()
    await guest.getByRole('heading', { name: 'Оплата 15000.00' }).waitFor()
    assert.equal(kassa.payments.length, created + 1)
    await guest.getByRole('link', { name: 'Заплатить' }).click()
    await guest.getByRole('heading', { name: 'Оплачено' }).waitFor()
    assert.equal(guest.url(), base + link)
    assert.equal((await guest.context().cookies()).length, 0)
    assert.deepEqual([(await billing(id)).paid, (await byId(admin, id)).stage], [1500000, 'work'])
    assert.equal(await cabinet(guest), 302)
    const late = await send(link, { invoice: first, terms: 1 })
    assert.deepEqual([late.status, (await late.text()).includes('<h1>Оплачено</h1>')], [200, true])

    // Второй счёт: та же ссылка, условия уже приняты. Начали в кабинете, продолжили по ссылке в другом браузере.
    await go(id, 'ready', 'payment')
    await notify(later())
    assert.equal(linkIn(email), link)
    const buyer = await fresh()
    await askCode(buyer, email)
    await buyer.getByLabel('Код из письма').fill(await codeOf(email, mails(email).length))
    await buyer.getByRole('button', { name: 'Войти' }).click()
    await buyer.getByRole('button', { name: 'Выйти' }).waitFor()
    // Ответ потерялся: повтор с того же ключа по ссылке проходит.
    kassa.fault = 'lost'
    assert.equal(await post(buyer, '/kabinet/orders/' + id + '/pay', { invoice: (await billing(id)).invoice.id }), 422)
    kassa.fault = null
    await guest.goto(base + link)
    assert.equal(await guest.getByText('Условия заказа').count(), 0)
    await guest.getByRole('button', { name: /^Оплатить/ }).click()
    await guest.getByRole('heading', { name: 'Оплата 15000.00' }).waitFor()
    assert.equal(kassa.payments.length, created + 2)
    // Срок вышел: возврат без входа, платить можно снова.
    await guest.getByRole('link', { name: 'Срок истёк' }).click()
    await guest.getByRole('button', { name: /^Оплатить/ }).waitFor()
    assert.equal(guest.url(), base + link)
    // Из кабинета по-прежнему возвращаемся в кабинет.
    await buyer.goto(base + '/kabinet/orders/' + id)
    await buyer.getByRole('button', { name: /^Оплатить/ }).click()
    await buyer.getByRole('link', { name: 'Срок истёк' }).click()
    await buyer.waitForURL(base + '/kabinet/orders/' + id + '**')
    // Начали по ссылке, продолжили в кабинете: итог на странице ссылки, вход цел.
    await guest.getByRole('button', { name: /^Оплатить/ }).click()
    await guest.getByRole('heading', { name: 'Оплата 15000.00' }).waitFor()
    await buyer.goto(base + '/kabinet/orders/' + id)
    await buyer.getByRole('button', { name: /^Продолжить оплату/ }).click()
    await buyer.getByRole('link', { name: 'Заплатить' }).click()
    await buyer.getByRole('heading', { name: 'Оплачено' }).waitFor()
    assert.equal(buyer.url(), base + link)
    assert.equal((await cabinet(buyer)).email, email)

    // Ссылки из почты на другом сайте: cookie с переходом не приходит, но вход остаётся.
    const fromMail = async (page, path) => {
      await page.goto(kassa.site + '/mail?to=' + encodeURIComponent(base + path))
      await page.getByRole('link', { name: 'Ссылка' }).click()
    }
    const before = (await buyer.context().cookies()).find(c => c.name === 'vovsuda_atelier_testing').value
    await fromMail(buyer, link)
    await buyer.getByRole('heading', { name: 'Оплачено' }).waitFor()
    assert.equal((await buyer.context().cookies()).find(c => c.name === 'vovsuda_atelier_testing').value, before)
    assert.equal((await cabinet(buyer)).email, email)
    await fromMail(buyer, '/kabinet')
    await buyer.getByRole('button', { name: 'Выйти' }).waitFor()
    await fromMail(buyer, '/kabinet/orders/' + id)
    await buyer.getByRole('heading', { name: garment }).waitFor()
    // Без входа ссылка в кабинет ведёт на вход, как и раньше.
    await fromMail(guest, '/kabinet')
    await guest.getByRole('button', { name: 'Получить код' }).waitFor()
    await buyer.context().close()

    // Отозван, отменён, снова открыт: что видно по ссылке. Для ремонта условий нет.
    const other = await crmless('По ссылке')
    await go(other, 'payment')
    const last = async () => plain(await (await fetch(base + otherLink)).text())
    await notify(later())
    const otherLink = linkIn(payerMail)
    assert(otherLink && otherLink !== link)
    assert((await last()).includes('Оплатить 1 000 ₽') && !(await last()).includes('Условия заказа'))
    assert.equal((await send(link, { invoice: (await billing(other)).invoice.id })).status, 200)
    assert.equal((await billing(other)).invoice.paying, false)
    assert.equal(await post(admin, '/orders/' + other + '/invoices/' + (await billing(other)).invoice.id + '/revoke', {}), 302)
    assert((await last()).includes('<h1>Платить не нужно</h1>') && !(await last()).includes('<form'))
    assert.equal(await bill(other), 302)
    assert((await last()).includes('Оплатить 1 000 ₽'))
    // Почту сменили: прежняя ссылка не действует и после возврата прежней почты.
    assert.equal(await post(admin, '/orders/' + other + '/email', { email: 'drugoi-' + tag + '@example.test' }), 302)
    assert.equal((await fetch(base + otherLink)).status, 404)
    assert.equal((await send(otherLink, { invoice: (await billing(other)).invoice.id })).status, 404)
    assert.equal((await send(otherLink + '/itog', {})).status, 404)
    assert.equal(await post(admin, '/orders/' + other + '/email', { email: payerMail }), 302)
    assert.equal((await fetch(base + otherLink)).status, 404)
    const dropped = await crmless('Отмена по ссылке')
    await go(dropped, 'payment')
    await notify(later())
    const droppedLink = linkIn(payerMail)
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: 'Отказ' }), 302)
    const gone = await (await fetch(base + droppedLink)).text()
    assert(gone.includes('<h1>Платить не нужно</h1>') && gone.includes('Заказ отменён.') && !gone.includes('<form'))
    // Число запросов ограничено.
    let limited = 0
    for (let i = 0; i < 70 && !limited; i++) limited = (await fetch(base + '/oplata/' + 'x'.repeat(48))).status === 429 ? 1 : 0
    assert.equal(limited, 1)
    await guest.context().close()
  }

  await notify(later())
  // Клиентка просит перенос: письмо команде с пожеланием, без её контактов. Мастеру не пишем.
  const teamMail = mails('admin@atelier.test').map(qp).find(text => text.includes('по заказу № ' + ownOrder.id + ':'))
  assert(teamMail.includes('Лучше вечером в будни') && teamMail.includes('/atelier/orders/' + ownOrder.id) && !teamMail.includes(mine))
  assert.equal(mails('master@atelier.test').length, 0)
  // Чеки выключены: в запросах к ЮKassa их нет.
  assert(kassa.bodies.length && kassa.bodies.every(body => !('receipt' in body)))
  }

  if (part('apply')) {
  // Лимит заявок с одного адреса — 30 в час, при полном прогоне часть его уже потрачена.
  execFileSync('php', ['artisan', 'cache:clear', '--quiet'], { env })
  // #63: вошедшего клиента форма не спрашивает о почте и Telegram.
  const [regular, secondMail, anotherMail] = ['svoya', 'vtoraya', 'drugaya-pochta'].map(name => name + '-' + tag + '@example.test')
  for (const [email, no_telegram] of [[regular, true], [secondMail, false]]) assert.equal(await post(admin, '/orders', {
    customer: 'Клиент Вошедший', phone: '+70000000012', email, garment: 'Прошлый заказ ' + tag, service: 'repair', due: '2031-07-01', price: '1000', deposit: '0', no_telegram, telegram: 'proshly_nik' }), 302)
  const [inside, second] = [await fresh(), await fresh()]
  await Promise.all([signIn(inside, regular), signIn(second, secondMail)])
  const requestOf = async garment => (await (await admin.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props.requests.find(r => r.garment === garment)
  const emailField = inside.getByRole('textbox', { name: 'Почта' })
  const submit = inside.getByRole('button', { name: 'Отправить заявку' })
  const accepted = inside.getByRole('heading', { name: /Заявка № \d+ принята/ })
  const again = async garment => {
    await inside.goto(base + '/zayavka')
    await inside.getByRole('radio', { name: /Ремонт и подгонка/ }).check()
    await inside.getByLabel('Вещь').fill(garment)
    await inside.getByLabel('Имя и фамилия').fill('Клиент Вошедший')
    await inside.getByLabel('Телефон').fill('+7 000 000-00-12')
    await inside.getByLabel('Фото или эскизы').setInputFiles([{ name: 'снимок.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') }])
    await inside.getByText('Даю согласие на обработку').click()
    await inside.waitForTimeout(3100)
  }
  const kept = async garment => assert.deepEqual([await inside.getByLabel('Вещь').inputValue(), await inside.getByLabel('Телефон').inputValue(),
    await inside.locator('.thumbs li').count(), await inside.getByLabel(/Даю согласие/).isChecked()], [garment, '+7 000 000-00-12', 1, true])

  await inside.getByRole('link', { name: 'Новая заявка' }).click()
  await inside.getByText('Заявка оформится на почту').waitFor()
  await inside.getByText(regular, { exact: true }).waitFor()
  assert.deepEqual([await emailField.count(), await inside.getByText('У меня нет Telegram').count()], [0, 0])
  // Ник спрашиваем, прежний не подставляем. С отметкой «нет Telegram» заказ его не сохранил.
  assert.equal(await inside.getByLabel('Ник в Telegram').inputValue(), '')
  assert(!(await (await second.request.get(base + '/zayavka')).text()).includes('proshly_nik'))
  assert.deepEqual((await queue(admin)).filter(o => o.garment === 'Прошлый заказ ' + tag).map(o => o.telegram).sort(), [null, 'proshly_nik'].sort())
  // Имя и телефон из прошлых заявок не подставляются, согласие не отмечено.
  assert.deepEqual([await inside.getByLabel('Имя и фамилия').inputValue(), await inside.getByLabel('Телефон').inputValue(), await inside.getByLabel(/Даю согласие/).isChecked()], ['', '', false])
  assert(!/Клиент Вошедший|000-00-12|\+7000/.test(await source(inside, '/zayavka')))
  assert(await inside.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const things = ['своя', 'другая почта', 'истекла', 'сменилась', 'вышли', 'гость'].map(name => 'Вещь ' + name + ' ' + tag)
  await again(things[0])
  await submit.click()
  await accepted.waitFor()
  await inside.getByText('Заявка оформлена на почту ' + regular).waitFor()
  assert.equal(await inside.getByText('Вход — по').count(), 0)
  const own63 = await requestOf(things[0])
  assert.deepEqual([own63.email, own63.no_telegram, own63.files.length], [regular, true, 1])

  // Другая почта: прежние вопросы, а страница подсказывает, где искать заявку.
  await again(things[1])
  await inside.getByRole('button', { name: 'Указать другую почту' }).click()
  await inside.getByRole('button', { name: 'Оформить на ' + regular }).click()
  assert.equal(await emailField.count(), 0)
  await inside.getByRole('button', { name: 'Указать другую почту' }).click()
  await inside.getByText('У меня нет Telegram').waitFor()
  await emailField.fill(anotherMail)
  await submit.click()
  await accepted.waitFor()
  await inside.getByText('Сейчас вы вошли с почтой ' + regular).waitFor()
  assert.deepEqual([(await requestOf(things[1])).email, (await requestOf(things[1])).no_telegram], [anotherMail, false])

  // Почту и ответ про Telegram сервер берёт из сессии, что бы ни пришло из формы. Чужую почту кабинета не принимает.
  const directly = async (garment, fields) => {
    const { uuid, started } = (await (await inside.request.get(base + '/zayavka', { headers: { 'X-Inertia': 'true' } })).json()).props
    await inside.waitForTimeout(3100)
    return post(inside, '/zayavka', { uuid, started, service: 'repair', customer: 'Клиент', phone: '+7 000 000-00-12', garment, consent_pd: true, ...fields })
  }
  assert.equal(await directly('Подмена ' + tag, { account: regular, email: 'chuzhaya@example.test', no_telegram: false }), 302)
  assert.deepEqual([(await requestOf('Подмена ' + tag)).email, (await requestOf('Подмена ' + tag)).no_telegram], [regular, true])
  // Новый ник означает, что писать можно, хотя раньше было отмечено «нет Telegram».
  assert.equal(await directly('Ник ' + tag, { account: regular, telegram: '@novy_nik' }), 302)
  assert.deepEqual([(await requestOf('Ник ' + tag)).telegram, (await requestOf('Ник ' + tag)).no_telegram], ['novy_nik', false])
  assert.equal(await directly('Чужая ' + tag, { account: 'chuzhaya@example.test' }), 422)
  assert.equal(await requestOf('Чужая ' + tag), undefined)

  // Сессия истекла, пока заполняли: ничего не пропало, почта подставлена, заявка уходит со второго нажатия.
  const insideCookies = await inside.context().cookies()
  await again(things[2])
  await inside.context().clearCookies()
  await submit.click()
  await inside.getByText('Вход в кабинет закончился, и заявка пока не отправлена', { exact: false }).waitFor()
  await inside.getByText('Проверьте почту и отметку про Telegram', { exact: false }).waitFor()
  await inside.waitForFunction(() => document.activeElement.classList.contains('notice'))
  await kept(things[2])
  assert.equal(await emailField.inputValue(), regular)
  assert.equal(await requestOf(things[2]), undefined)
  assert(await inside.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await submit.click()
  await accepted.waitFor()
  await inside.getByText('Вход — по этой почте').waitFor()
  assert.equal((await requestOf(things[2])).email, regular)

  // В кабинет вошли с другой почтой: молча почту не меняем.
  await inside.context().clearCookies()
  await inside.context().addCookies(insideCookies)
  await again(things[3])
  await inside.context().clearCookies()
  await inside.context().addCookies(await second.context().cookies())
  await submit.click()
  await inside.getByText('Теперь вы в кабинете с другой почтой', { exact: false }).waitFor()
  await kept(things[3])
  await inside.getByText(secondMail, { exact: true }).waitFor()
  assert.equal(await requestOf(things[3]), undefined)
  await submit.click()
  await accepted.waitFor()
  assert.deepEqual([(await requestOf(things[3])).email, (await requestOf(things[3])).no_telegram], [secondMail, false])

  // Вышли в соседней вкладке.
  await again(things[4])
  assert.equal(await post(inside, '/kabinet/vyhod', {}), 302)
  await submit.click()
  await inside.getByText('Вход в кабинет закончился', { exact: false }).waitFor()
  await kept(things[4])
  assert.equal(await emailField.inputValue(), secondMail)

  // Гость: истёкшая сессия продлевается сама. Страница старше суток просит нажать ещё раз, а введённое остаётся.
  await again(things[5])
  await emailField.fill(anotherMail)
  await inside.context().clearCookies()
  await submit.click()
  await accepted.waitFor({ timeout: 10000 })
  assert.equal((await requestOf(things[5])).email, anotherMail)
  const old = execFileSync('php', ['-r', `require 'vendor/autoload.php'; $app = require 'bootstrap/app.php';
    $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap(); echo Crypt::encryptString((string) (time() - 90000));`], { env }).toString()
  await inside.route(base + '/zayavka', async route => {
    if (route.request().isNavigationRequest() === false) return route.fallback()
    const response = await route.fetch(), html = await response.text()
    assert(html.includes('&quot;started&quot;:&quot;'))
    return route.fulfill({ response, body: html.replace(/(&quot;started&quot;:&quot;)[^&]+/, '$1' + old) })
  })
  await again(things[5] + ' сутки')
  await emailField.fill(anotherMail)
  await submit.click()
  await inside.getByText('Страница была открыта больше суток').waitFor()
  await kept(things[5] + ' сутки')
  await submit.click()
  await accepted.waitFor({ timeout: 10000 })
  assert.equal((await requestOf(things[5] + ' сутки')).email, anotherMail)
  await inside.context().close()
  await second.context().close()
  }

  if (part('crm')) {
    // RetailCRM (имитация): заказ, стадии и платежи уходят отдельно, повтор не создаёт дубль.
    // artisan запускается асинхронно: имитация CRM отвечает из этого же процесса.
    const artisan = async (...args) => {
      try {
        return [0, (await promisify(execFile)('php', ['artisan', ...args], { env })).stdout]
      } catch (e) {
        return [e.code, e.stdout]
      }
    }
    const sync = () => artisan('atelier:crm-sync', '--limit=5000')
    assert.equal((await artisan('atelier:crm-check'))[0], 0)
    delete crm.statuses['atelier-fitting']
    crm.scopes.pop()
    const [checkCode, checkText] = await artisan('atelier:crm-check')
    assert.equal(checkCode, 1)
    assert.match(checkText, /нет права reference_read[^]*статус atelier-fitting/)
    crm.scopes.push('reference_read')
    crm.statuses['atelier-fitting'] = { code: 'atelier-fitting', active: true }
    await sync() // Заказы предыдущих шагов и прогонов.

    const digits = String(Date.now()).slice(-7)
    const crmPhone = n => '+7 (90' + n + ') ' + digits.slice(0, 3) + '-' + digits.slice(3)
    const crmOrder = async (name, fields) => {
      const title = name + ' ' + tag
      assert.equal(await post(admin, '/orders', { customer: 'Тест Примерова', garment: title, service: 'repair',
        due: '2031-07-01', price: '13000,51', deposit: '0', email: null, ...fields }), 302)
      return (await queue(admin)).find(o => o.garment === title)
    }
    const inCrm = order => crm.orders.filter(o => o.items[0].productName.endsWith(': ' + order.garment))
    const paid = order => crm.payments.filter(p => p.order === inCrm(order)[0].id).map(p => p.amount)
    const move = (order, from, to) => post(admin, '/orders/' + order.id + '/stage', { from, to })
    const crmState = async order => (await byId(admin, order.id)).crm

    // Одна клиентка магазина с тем же телефоном в другой записи; похожие номер и почта не подходят.
    const known = crm.addCustomer({ firstName: 'Тест', phones: [{ number: '8' + crmPhone(1).replace(/\D/g, '').slice(1) }] })
    crm.addCustomer({ firstName: 'Похожая', email: 'x-crm-' + tag + '@example.test', phones: [{ number: '+3' + crmPhone(1).replace(/\D/g, '') }] })
    const sentOrder = await crmOrder('Передача', { phone: crmPhone(1), email: 'crm-' + tag + '@example.test',
      service: 'pattern', deposit: '3000.51' })
    assert.deepEqual([sentOrder.crm.state, sentOrder.crm.url], ['waiting', null])
    await settle(sentOrder.id)
    assert.equal(await move(sentOrder, 'work', 'ready'), 302)
    await settle(sentOrder.id)
    assert.equal(await post(admin, '/orders/' + sentOrder.id + '/handover', { mark: 'issue' }), 302)
    const handed = await byId(admin, sentOrder.id)
    assert.equal(await post(admin, '/orders/' + sentOrder.id + '/handover/undo',
      { field: 'handover_state', change: handed.handover.undo.handover_state.id }), 302)
    await sync()
    const [remote, ...copies] = inCrm(sentOrder)
    assert.equal(copies.length, 0)
    assert.match(remote.externalId, /^atelier-[0-9a-f-]{36}$/)
    assert.deepEqual([remote.site, remote.orderType, remote.number, remote.customer.id, remote.items[0].initialPrice, remote.firstName, remote.lastName],
      ['atelier', 'atelier', 'AT-' + sentOrder.id, known.id, 13000.51, 'Тест', 'Примерова'])
    assert.deepEqual(remote.statuses, ['prepay', 'work', 'ready', 'payment', 'issued', 'payment'].map(x => 'atelier-' + x))
    assert.deepEqual(paid(sentOrder), [3000.51, 10000])
    assert.deepEqual(await crmState(sentOrder), { state: 'sent', url: crm.url + '/orders/' + remote.id + '/edit', error: null, candidates: [] })
    const requests = crm.log.length
    await sync()
    assert.equal(crm.log.length, requests)

    // Ответ потерян после создания клиентки, заказа и платежа: повтор находит записи и не создаёт дублей.
    const lost = await crmOrder('Обрыв', { phone: crmPhone(2), service: 'pattern', deposit: '100' })
    await settle(lost.id)
    for (const path of [/customers\/create$/, /orders\/create$/, /payments\/create$/]) {
      crm.fault = { path, mode: 'lost' }
      await sync()
      crm.fault = null
      assert.deepEqual([(await crmState(lost)).state, (await crmState(lost)).error], ['retry', 'Нет связи с RetailCRM'])
      const quiet = crm.log.length
      await sync() // Срок следующей попытки ещё не наступил. Смена стадии от платежа не зависит и уходит.
      assert.deepEqual(crm.log.slice(quiet).filter(line => /create$/.test(line)), [])
      assert.equal(await post(admin, '/orders/' + lost.id + '/crm/retry', {}), 302)
    }
    await sync()
    assert.equal(inCrm(lost).length, 1)
    assert.deepEqual(paid(lost), [100])
    assert.equal(crm.customers.filter(c => c.phones.some(p => p.number === crmPhone(2))).length, 1)
    assert.equal((await crmState(lost)).state, 'sent')

    // Статуса нет в справочнике CRM: ошибка видна, следующие стадии ждут, платёж уходит. После «Повторить» порядок сохранён.
    delete crm.statuses['atelier-fitting']
    await go(lost.id, 'fitting', 'work', 'ready')
    await settle(lost.id)
    await sync()
    assert.equal((await crmState(lost)).state, 'failed')
    assert.match((await crmState(lost)).error, /400.*status: Status does not exist/)
    assert.deepEqual(inCrm(lost)[0].statuses, ['atelier-prepay', 'atelier-work'])
    assert.deepEqual(paid(lost), [100, 12900.51])
    crm.statuses['atelier-fitting'] = { code: 'atelier-fitting', active: true }
    await open(admin, lost.garment)
    await admin.locator('.acard .crm').getByRole('button', { name: 'Повторить' }).click()
    await until(async () => (await crmState(lost)).state === 'retry')
    await sync()
    assert.deepEqual(inCrm(lost)[0].statuses, ['prepay', 'work', 'fitting', 'work', 'ready', 'payment'].map(x => 'atelier-' + x))
    assert.equal((await crmState(lost)).state, 'sent')

    // Телефон у одной клиентки, почта у другой: решает администратор. Следующий заказ с теми же контактами уже не спрашивает.
    const contacts = { phone: crmPhone(3), email: 'two-' + tag + '@example.test' }
    crm.addCustomer({ firstName: 'Телефонова', phones: [{ number: contacts.phone }] })
    const right = crm.addCustomer({ firstName: 'Почтова', email: contacts.email })
    const doubtful = await crmOrder('Выбор', contacts)
    await sync()
    assert.equal((await crmState(doubtful)).candidates.length, 2)
    assert.equal(inCrm(doubtful).length, 0)
    assert.equal(await post(admin, '/orders/' + doubtful.id + '/crm/customer', { customer: known.id }), 422)
    await open(admin, doubtful.garment)
    await admin.locator('.acard .crm').getByRole('button', { name: 'Почтова' }).click()
    await until(async () => (await crmState(doubtful)).state === 'waiting')
    assert.equal(await post(admin, '/orders/' + doubtful.id + '/crm/customer', { customer: right.id }), 422)
    const again = await crmOrder('Второй', contacts)
    await sync()
    assert.deepEqual([doubtful, again].map(o => inCrm(o)[0].customer.id), [right.id, right.id])
    // «Завести новую» при неоднозначном совпадении.
    const twins = { phone: crmPhone(4) }
    for (const firstName of ['Первая', 'Вторая']) crm.addCustomer({ firstName, phones: [{ number: twins.phone }] })
    const fresher = await crmOrder('Новая клиентка', twins)
    await sync()
    assert.equal(await post(admin, '/orders/' + fresher.id + '/crm/customer', { customer: null }), 302)
    await sync()
    assert.equal(inCrm(fresher)[0].customer.id, crm.customers.at(-1).id)
    assert.equal(crm.customers.at(-1).site, 'atelier')

    // CRM недоступна: работа ателье не останавливается, запуск прекращается на первой ошибке.
    crm.fault = { path: /./, mode: 'down' }
    const offline = await crmOrder('Без связи', { phone: crmPhone(5) })
    assert.equal(await move(offline, 'work', 'ready'), 302)
    const attempts = crm.log.length
    await sync()
    assert.equal(crm.log.length, attempts + 1)
    crm.fault = null
    assert.deepEqual([(await crmState(offline)).state, (await byId(admin, offline.id)).stage], ['retry', 'ready'])

    {
      // Возврат: удержание, две оплаты, потерянный ответ, отказ и повтор, CRM. Отмена, цена и доставка тоже уходят.
      const back = async (id, withheld, extra = {}) => post(admin, '/orders/' + id + '/refunds',
        { withheld, available: (await billing(id)).refundable ?? 1, reason: 'Ткань и лекала', ...extra })
      const records = order => crm.payments.filter(p => p.order === inCrm(order)[0].id).map(p => [p.amount, p.status])
      const cron = async () => artisan('atelier:payments')
      const order = await crmOrder('Возврат', { phone: crmPhone(6), email: 'vozvrat-' + tag + '@example.test', service: 'pattern', price: '30000', deposit: '17000' })
      await settle(order.id)
      assert.equal(await post(admin, '/orders/' + order.id + '/price', { price: '34000', deposit: '17000' }), 302)
      assert.equal(await post(admin, '/orders/' + order.id + '/handover/method', { method: 'delivery' }), 302)
      await go(order.id, 'ready')
      await settle(order.id, '500')
      await sync()
      assert.deepEqual([inCrm(order)[0].items[0].initialPrice, inCrm(order)[0].delivery.cost], [34000, 500])
      assert.deepEqual(records(order), [[17000, 'paid'], [17500, 'paid']])
      // До отмены возврата нет, удержать всё или больше нельзя, остаток по платежу меньше рубля тоже.
      assert.equal((await billing(order.id)).refundable, null)
      assert.equal(await back(order.id, '5000'), 422)
      assert.equal(await post(admin, '/orders/' + order.id + '/cancel', { reason: 'Клиентка передумала' }), 302)
      assert.equal((await billing(order.id)).refundable, 3450000)
      for (const bad of ['34500', '40000', '17000.50', '-1']) assert.equal(await back(order.id, bad), 422, bad)
      assert.equal(await back(order.id, '5000', { available: 100 }), 422)
      assert.equal(kassa.refunds.length, 0)
      // Вернуть 29 500: последний платёж целиком и 12 000 из первого. Второй ответ теряется и находится поиском, без второго возврата.
      await open(admin, order.garment)
      await admin.locator('.acard').getByLabel('Удержать').fill('5000')
      await admin.locator('.acard').getByLabel('Расчёт удержания').fill('Ткань 3 000 ₽, лекала 2 000 ₽')
      assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      kassa.fault = 'lost'
      await admin.locator('.acard').getByRole('button', { name: /^Вернуть 29/ }).click()
      await until(async () => (await billing(order.id)).refunds[0]?.state === 'waiting')
      await until(() => kassa.refunds.length === 2)
      await admin.locator('.acard').getByText('Возврат обрабатывается').waitFor()
      kassa.fault = null
      kassa.keys.clear() // Прошли сутки: ключ ЮKassa уже не помнит.
      assert.equal(await back(order.id, '1000'), 422)
      assert.equal(await post(admin, '/orders/' + order.id + '/stage', { from: 'done', to: 'work' }), 422)
      assert.match((await byId(admin, order.id)).blocks.work, /уже был возврат/)
      for (let i = 0; i < 2; i++) await cron()
      assert.deepEqual(kassa.refunds.map(r => r.amount.value), ['17500.00', '12000.00'])
      const returned = await billing(order.id)
      assert.deepEqual([returned.refunds[0].state, returned.refunds[0].amount, returned.refunds[0].withheld, returned.refundable],
        ['done', 2950000, 500000, 500000])
      await sync()
      // Форма повторного возврата спрятана за ссылкой: удержанное не вернуть случайно.
      await open(admin, order.garment)
      assert.equal(await admin.locator('.acard').getByLabel('Удержать').count(), 0)
      await admin.locator('.acard').getByRole('button', { name: 'Вернуть ещё' }).click()
      await admin.locator('.acard').getByLabel('Удержать').waitFor()
      assert.equal(inCrm(order)[0].status, 'cancel-other')
      assert.deepEqual(records(order), [[5000, 'paid'], [17500, 'returned'], [12000, 'returned']])
      // Вещь отдали: в CRM заказ остаётся отменённым.
      assert.equal(await post(admin, '/orders/' + order.id + '/handover', { mark: 'send' }), 302)
      // Остаток возвращают позже: отказ ЮKassa виден, повтор идёт с новым ключом, ожидающий возврат закрывает уведомление.
      kassa.refund = 'canceled'
      assert.equal(await back(order.id, '0'), 302)
      let last = (await billing(order.id)).refunds.at(-1)
      assert.deepEqual([last.state, last.failed[0].error], ['failed', 'ЮKassa отменила возврат: insufficient_funds'])
      kassa.refund = 'reject'
      assert.equal(await post(admin, '/orders/' + order.id + '/refunds/' + last.failed[0].id + '/retry', {}), 302)
      assert.equal((await billing(order.id)).refunds.at(-1).state, 'failed')
      kassa.refund = 'pending'
      assert.equal(await post(admin, '/orders/' + order.id + '/refunds/' + last.failed[0].id + '/retry', {}), 302)
      const waiting = kassa.refunds.at(-1)
      assert.equal(await webhook(waiting, 'refund.succeeded'), 200)
      assert.equal((await billing(order.id)).refunds.at(-1).state, 'waiting')
      waiting.status = 'succeeded'
      kassa.refund = 'succeeded'
      for (let i = 0; i < 2; i++) assert.equal(await webhook(waiting, 'refund.succeeded'), 200)
      last = (await billing(order.id)).refunds.at(-1)
      assert.deepEqual([last.state, last.returned, (await billing(order.id)).refundable], ['done', 500000, null])
      assert.equal(kassa.refunds.filter(r => r.status === 'succeeded').reduce((sum, r) => sum + Number(r.amount.value), 0), 34500)
      await sync()
      await sync()
      assert.equal(inCrm(order)[0].status, 'cancel-other')
      assert.deepEqual(records(order), [[5000, 'returned'], [17500, 'returned'], [12000, 'returned']])
      // Клиентка видит сумму, удержание и расчёт, но не автора.
      assert.equal(await post(admin, '/orders/' + order.id + '/email', { email: payerMail }), 302)
      const seen = (await cabinet(payer)).orders.find(o => o.id === order.id)
      assert.deepEqual(seen.refunds.map(r => [r.amount, r.withheld, r.done]), [[2950000, 500000, true], [500000, 0, true]])
      assert(!JSON.stringify(seen).includes('admin@'))
      // Ошибочную отмену без возврата можно вернуть, стадия возвращается и в CRM.
      const mistake = await crmOrder('Ошибочная отмена', { phone: crmPhone(7) })
      assert.equal(await post(admin, '/orders/' + mistake.id + '/cancel', { reason: 'Ошибка' }), 302)
      await sync()
      assert.equal(await post(admin, '/orders/' + mistake.id + '/stage', { from: 'done', to: 'work' }), 302)
      await sync()
      assert.deepEqual(inCrm(mistake)[0].statuses, ['atelier-work', 'cancel-other', 'atelier-work'])
    }

    // Мастеру и клиентке передача не видна.
    assert((await queue(master)).every(o => !('crm' in o)))
    for (const action of ['retry', 'customer']) {
      assert.equal(await post(master, '/orders/' + offline.id + '/crm/' + action, { customer: null }), 403)
    }
  }

  if (part('notices')) {
    // Уведомления: одно письмо на публичное изменение, исправленная сразу ошибка письма не даёт.
    const subjects = email => mails(email).map(entry => {
      const raw = entry.match(/^Subject: (.*(?:\r?\n[ \t].*)*)/m)[1]
      return raw.replace(/\?=\s+=\?/g, '?==?').replace(/\r?\n(?=[ \t])/g, '').replace(/=\?utf-8\?Q\?(.*?)\?=/gi, (_, text) => qp(text.replace(/_/g, ' ')))
        .replace(/ — ателье VOVSUDA$/, '')
    })
    const place = async (name, fields = {}) => {
      const email = name + '-' + tag + '@example.test', garment = 'Уведомления ' + name + ' ' + tag
      assert.equal(await post(admin, '/orders', { customer: 'Тест Письмова', phone: '+70000000055', email, garment,
        service: 'repair', due: '2031-05-14', price: '100', deposit: '0', ...fields }), 302)
      return { email, ...(await queue(admin)).find(o => o.garment === garment) }
    }
    const journal = async order => (await byId(admin, order.id)).notices.map(n => [n.title, n.state])
    // Письма прошлых шагов уходят первыми и дальше не мешают.
    await notify(later())

    const order = await place('status')
    await notify()
    assert.deepEqual(subjects(order.email), ['Заказ № ' + order.id + ' оформлен'])
    assert(qp(mails(order.email)[0]).includes('пн–пт с 10:00 до 19:00, по предварительной записи. Записаться: +7 916 793-52-08.'))
    assert(qp(mails(order.email)[0]).includes('http://127.0.0.1:8123/atelier/kabinet'))
    // Готовность отметили и сразу вернули: письма нет. Внутренние стадии клиентке не сообщаются.
    await go(order.id, 'ready')
    await notify()
    await go(order.id, 'work', 'fitting')
    await notify(later())
    await go(order.id, 'work')
    await notify(later())
    assert.equal(mails(order.email).length, 1)
    // Готово → в работе → готово внутри паузы: одно письмо.
    await go(order.id, 'ready', 'work', 'ready')
    await notify(later())
    await notify(later())
    const about = 'Заказ № ' + order.id
    assert.deepEqual(subjects(order.email).slice(1), [about + ' готов'])
    const text = email => qp(mails(email).at(-1)).replace(/\u00a0/g, ' ')
    assert(text(order.email).includes('Приходите посмотреть и забрать: Семёновский переулок') && text(order.email).includes('Остаток 100 ₽ оплатите, когда всё проверите.'), text(order.email))
    // Тот же статус после возврата внутри паузы повторно не приходит.
    await go(order.id, 'work', 'ready')
    await notify(later())
    assert.equal(mails(order.email).length, 2)
    // Клиентке сказали «готово», а заказ вернулся в работу: письмо о доработке, затем снова о готовности.
    await go(order.id, 'work')
    await notify(later())
    await go(order.id, 'fitting')
    await notify(later())
    await go(order.id, 'ready')
    await notify(later())
    assert.deepEqual(subjects(order.email).slice(2), [about + ': нужна доработка', about + ' готов'])
    // Доставка: письмо при передаче, о «Доставлено» не пишем.
    assert.equal(await post(admin, '/orders/' + order.id + '/handover/method', { method: 'delivery' }), 302)
    await settle(order.id, '0')
    for (const mark of ['send', 'deliver']) {
      assert.equal(await post(admin, '/orders/' + order.id + '/handover', { mark }), 302)
      await notify(later())
    }
    assert.deepEqual(subjects(order.email).slice(4), [about + ' передан в доставку'])

    // Пошив: одно письмо о заказе и первом счёте, через паузу. После оплаты, при начале работы, писем нет.
    const sewn = await place('sewn', { service: 'pattern', price: '300', deposit: '200' })
    await notify()
    assert.equal(mails(sewn.email).length, 0)
    await notify(later())
    assert.deepEqual(subjects(sewn.email), ['Заказ № ' + sewn.id + ' оформлен'])
    assert(text(sewn.email).includes('Чтобы мы начали работу, оплатите первый этап: 200 ₽. Входить в кабинет не нужно:'), text(sewn.email))
    assert(text(sewn.email).includes('http://127.0.0.1:8123/atelier/oplata/'), text(sewn.email))
    await settle(sewn.id)
    await notify(later())
    assert.equal(mails(sewn.email).length, 1)
    // Готово с доставкой: сначала посчитаем её. Если счёт ушёл сразу, письма «готов» нет, только о счёте.
    assert.equal(await post(admin, '/orders/' + sewn.id + '/handover/method', { method: 'delivery' }), 302)
    await go(sewn.id, 'ready')
    await notify(later())
    assert.equal(subjects(sewn.email).at(-1), 'Заказ № ' + sewn.id + ' готов')
    assert(text(sewn.email).includes('Посчитаем доставку и пришлём счёт.') && !text(sewn.email).includes('Приходите'), text(sewn.email))
    const quick = await place('quick')
    await notify()
    await go(quick.id, 'ready', 'payment')
    await notify(later())
    assert.deepEqual(subjects(quick.email).slice(1), ['Счёт по заказу № ' + quick.id])

    // Счёт: письмо через паузу. Отозванный и уже оплаченный счёт письма не дают.
    const billed = await place('invoice')
    await go(billed.id, 'ready')
    await notify(later())
    const letters = mails(billed.email).length
    const billPath = '/orders/' + billed.id + '/invoices'
    await go(billed.id, 'payment')
    assert.equal(await post(admin, billPath + '/' + (await billing(billed.id)).invoice.id + '/revoke', {}), 302)
    await notify(later())
    assert.equal(mails(billed.email).length, letters)
    assert.equal(await bill(billed.id), 302)
    await notify()
    assert.equal(mails(billed.email).length, letters)
    await notify(later())
    await notify(later())
    assert.deepEqual(subjects(billed.email).slice(letters), ['Счёт по заказу № ' + billed.id])
    const bodyText = qp(mails(billed.email).at(-1)).replace(/\u00a0/g, ' ')
    assert(bodyText.includes(`Мы выставили счёт по заказу № ${billed.id} (${billed.garment}): 100 ₽, вся стоимость.`), bodyText)
    assert(!subjects(order.email).some(s => s.startsWith('Счёт')))
    // Новая стоимость: несколько правок внутри паузы — одно письмо с последней суммой. Сумма счёта прежняя — письма нет.
    const reprice = (id, price, deposit = '0') => post(admin, '/orders/' + id + '/price', { price, deposit })
    for (const price of ['120', '130']) assert.equal(await reprice(billed.id, price), 302)
    await notify(later())
    assert.equal(mails(billed.email).length, letters + 2)
    assert(text(billed.email).includes('130 ₽, вся стоимость.'), text(billed.email))
    const same = await place('same', { service: 'pattern', price: '300', deposit: '200' })
    await notify(later())
    for (const price of ['400', '500']) {
      assert.equal(await reprice(same.id, price, '200'), 302)
      await notify(later())
    }
    assert.deepEqual(subjects(same.email), ['Заказ № ' + same.id + ' оформлен'])
    assert.equal(await reprice(same.id, '500', '250'), 302)
    await notify(later())
    assert.deepEqual(subjects(same.email).slice(1), ['Счёт по заказу № ' + same.id])
    assert(text(same.email).includes('250 ₽, этап 1.'), text(same.email))

    // Возврат: письмо, когда вернулись все части, с удержанием и расчётом. О повторном — «ещё» и общая сумма.
    const refunded = await place('refund', { service: 'pattern', price: '300', deposit: '200' })
    await settle(refunded.id)
    await go(refunded.id, 'ready')
    await settle(refunded.id)
    assert.equal(await post(admin, '/orders/' + refunded.id + '/cancel', { reason: 'Клиентка передумала' }), 302)
    await notify(later())
    const early = mails(refunded.email).length
    const giveBack = async (withheld, reason) => post(admin, '/orders/' + refunded.id + '/refunds',
      { withheld, available: (await billing(refunded.id)).refundable, reason })
    const body = () => qp(mails(refunded.email).at(-1)).replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n')
    kassa.refund = 'pending'
    assert.equal(await giveBack('50', 'Ткань 30 ₽, лекала 20 ₽.'), 302)
    const [first, second] = kassa.refunds.slice(-2)
    first.status = second.status = 'succeeded'
    assert.equal(await webhook(first, 'refund.succeeded'), 200)
    await notify(later())
    assert.equal(mails(refunded.email).length, early)
    assert.equal(await webhook(second, 'refund.succeeded'), 200)
    await notify()
    await notify(later())
    assert.deepEqual(subjects(refunded.email).slice(early), ['Возврат по заказу № ' + refunded.id])
    assert(body().includes(`(${refunded.garment}) отменён, мы вернули 250 ₽. Они придут тем же`), body())
    assert(body().includes('Удержали 50 ₽. Расчёт: Ткань 30 ₽, лекала 20 ₽.\n'), body())
    assert(body().includes('Если есть вопросы по расчёту, пожалуйста, позвоните нам: +7 916 793-52-08.'), body())
    kassa.refund = 'succeeded'
    assert.equal(await giveBack('0', 'Возвращаем остаток'), 302)
    await notify()
    assert.equal(mails(refunded.email).length, early + 2)
    assert(body().includes('мы вернули ещё 50 ₽, всего 300 ₽. Деньги придут') && body().includes('Из оплаты ничего не удержали.'), body())

    // Встреча: предложение, перенос до письма и после, подтверждение, напоминание накануне.
    const visit = await place('meeting', { service: 'pattern', deposit: '50', no_telegram: true })
    assert.equal(visit.no_telegram, true)
    await go(visit.id, 'work')
    const day = later(5 * 1440).toISOString().slice(0, 10)
    const meeting = async () => (await byId(admin, visit.id)).meetings.at(-1)
    const act = async (action, data = {}) => post(admin, '/orders/' + visit.id + '/meetings/' + (await meeting()).id + '/status',
      { action, from: (await meeting()).status, ...data })
    assert.equal(await post(admin, '/orders/' + visit.id + '/meetings', { starts_at: day + 'T12:00' }), 302)
    assert.equal(await act('move', { starts_at: day + 'T13:00' }), 302)
    await notify(later())
    const told = () => subjects(visit.email).slice(1).map(s => s.replace(/\d+ [а-я]+, /, ''))
    assert.deepEqual(told(), ['Примерка 13:00: подтвердите время'])
    assert.equal(await act('move', { starts_at: day + 'T14:00' }), 302)
    await notify(later())
    assert.equal(await act('confirm'), 302)
    await notify(later())
    await notify(later())
    assert.deepEqual(told().slice(1), ['Новое время примерки: 14:00', 'Примерка подтверждена: 14:00'])
    const eve = hour => new Date(Date.parse(day + 'T00:00:00Z') - 86400000 + hour * 3600000)
    await notify(eve(6)) // 9:00 в Москве
    assert.equal(told().length, 3)
    await notify(eve(8))
    await notify(eve(9))
    assert.deepEqual(told().slice(3), ['Завтра примерка в 14:00'])

    assert.equal(mails('master@atelier.test').length, 0)

    // Почта не работает: ателье работает, письмо ждёт, администратор видит причину и повторяет сам.
    const down = await place('down')
    await notify(null, { ATELIER_TEST_MAIL_DOWN: '1' })
    assert.deepEqual(await journal(down), [['Заказ оформлен', 'pending']])
    const waiting = (await byId(admin, down.id)).notices[0]
    assert.equal(waiting.error, 'Почта хостинга не приняла письмо')
    await notify()
    assert.equal(mails(down.email).length, 0)
    assert.equal(await post(master, '/notices/' + waiting.id + '/retry', {}), 403)
    assert.equal(await post(admin, '/notices/' + waiting.id + '/retry', {}), 302)
    await notify()
    assert.deepEqual([mails(down.email).length, await journal(down)], [1, [['Заказ оформлен', 'sent']]])
    assert.equal(await post(admin, '/notices/' + waiting.id + '/retry', {}), 302)
    await notify()
    assert.equal(mails(down.email).length, 1)
    // Без почты письма нет, причина видна. Мастеру журнал и отметка о Telegram не передаются.
    const silent = await place('silent', { email: '' })
    await notify()
    assert.equal((await byId(admin, silent.id)).notices[0].error, 'Почта не указана')
    assert((await queue(master)).every(o => !('notices' in o) && !('no_telegram' in o)))
    await open(admin, order.garment)
    await admin.locator('.acard .letters summary').click()
    await admin.locator('.acard .letters').getByText('Нужна доработка · отправлено', { exact: false }).waitFor()
    assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }

  if (part('bell')) {
    // #77: колокольчик, звук и самообновление доски. Два сотрудника в двух браузерах, время страниц переводит тест.
    execFileSync('php', ['artisan', 'cache:clear', '--quiet'], { env })
    const bell = async (page, path = '/bell') => (await page.request.get(base + path, { headers: { Accept: 'application/json' } })).json()
    const read = async page => { assert.equal(await post(page, '/bell/seen', {}), 200); assert.equal((await bell(page)).unread, 0) }
    const heard = page => page.evaluate(() => window.rang)
    const ears = () => {
      window.rang = 0
      window.AudioContext = class {
        state = 'suspended'; currentTime = 0; destination = {}
        resume() { this.state = 'running'; return Promise.resolve() }
        createOscillator() { return { frequency: {}, connect: to => to, start(at) { if (!at) window.rang++ }, stop() {} } }
        createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: to => to } }
      }
    }
    const errors = []
    /** Часы страницы переводит тест: они стоят, пока сервер не ответил, иначе на медленной машине истекает предел ожидания. */
    const clocked = async page => {
      const flying = new Set()
      page.on('request', request => flying.add(request))
      for (const end of ['requestfinished', 'requestfailed']) page.on(end, request => flying.delete(request))
      page.answered = () => until(async () => !flying.size)
      page.on('pageerror', error => errors.push(error.message))
      await page.clock.install()
      return page
    }
    const tick = async page => {
      await page.clock.runFor(1000)
      await page.waitForTimeout(30)
      await page.answered()
    }
    const window2 = async (from, viewport = { width: 1482, height: 760 }) => {
      const context = await browser.newContext({ viewport, storageState: await from.context().storageState() })
      await context.addInitScript(ears)
      const page = await context.newPage()
      page.setDefaultTimeout(6500)
      return clocked(page)
    }
    const start = async page => {
      const first = page.waitForResponse(base + '/bell')
      await page.goto(base + '/orders')
      await first
      await page.waitForTimeout(100)
    }
    /** Время страницы идёт, пока не случится ожидаемое. Меньше чем за две проверки — уже ошибка. */
    const soon = async (page, check, what) => {
      for (let i = 0; i < 45; i++) {
        if (await check()) return
        await tick(page)
      }
      throw new Error('Не дождались: ' + what)
    }
    const passed = async page => { for (let i = 0; i < 23; i++) await tick(page) }
    const badge = page => page.locator('.bell-count')
    const count = async page => await badge(page).count() ? Number(await badge(page).textContent()) : 0
    const button = page => page.getByRole('button', { name: /^Уведомления/ })
    const rows = page => page.locator('.bell-list .menu-item')
    const spot = (page, key) => page.locator(`[data-card=${key}]`)
    const column = (page, key) => page.locator(`.col:has([data-card=${key}]) h2`).textContent().then(text => text.replace(/\d+$/, ''))
    const make = async (garment, fields = {}) => {
      assert.equal(await post(admin, '/orders', { customer: 'Тест Звонкова', phone: '+70000000077', email: payerMail, garment, service: 'repair', due: '2031-07-01', price: '1000', deposit: '0', ...fields }), 302)
      return (await queue(admin)).find(o => o.garment === garment).id
    }
    const move = async (page, id, to) => assert.equal(await post(page, '/orders/' + id + '/stage', { from: (await byId(admin, id)).stage, to }), 302)

    const old = await make('Звонок старый ' + tag)
    await Promise.all([read(admin), read(master)])
    const [boss, sewer] = [await window2(admin), await window2(master)]
    await Promise.all([start(boss), start(sewer)])
    assert.deepEqual([await count(boss), await count(sewer)], [0, 0])

    // Без нажатия на странице браузер звук не разрешает: сигнала нет, ошибки тоже. Счётчик и доска работают.
    await move(master, old, 'ready')
    await soon(boss, async () => await count(boss) === 1, 'счётчик у администратора')
    assert.equal(await heard(boss), 0)
    await soon(boss, async () => await column(boss, 'order' + old) === 'Готово к выдаче', 'доска обновилась сама')
    for (const page of [boss, sewer]) await page.locator('.tools').click({ position: { x: 700, y: 5 } })
    // Своё действие молчит и в списке его нет.
    await passed(sewer)
    assert.deepEqual([await count(sewer), await heard(sewer)], [0, 0])
    assert(!(await bell(master)).events.some(e => e.text === 'Новая стадия: «Готово к выдаче»' && e.garment === 'Звонок старый ' + tag))

    // Новый заказ слышит мастер, а администратор, который его передал, нет.
    const id = await make('Звонок ' + tag, { service: 'pattern', deposit: '400' })
    await soon(sewer, async () => await heard(sewer) === 1, 'сигнал мастеру')
    assert.equal(await count(sewer), 1)
    await soon(sewer, async () => await spot(sewer, 'order' + id).count() === 1, 'новый заказ на доске мастера')
    await passed(boss)
    assert.deepEqual([await count(boss), await heard(boss)], [1, 0])

    // Список: что, изделие, клиент, когда. Открыли — прочитано на всех устройствах. Строка открывает карточку.
    await button(sewer).click()
    await sewer.locator('.bell-list .fresh').waitFor()
    assert.match(await rows(sewer).first().innerText(), new RegExp(`^Новый заказ\\s+Звонок ${tag} · Тест Звонкова\\s+\\d\\d:\\d\\d$`))
    await until(async () => (await bell(master)).unread === 0)
    await until(async () => await count(sewer) === 0)
    await rows(sewer).first().click()
    await sewer.getByRole('heading', { name: 'Звонок ' + tag, exact: true }).waitFor()
    assert.equal(sewer.url(), base + '/orders/' + id)
    await sewer.getByRole('link', { name: 'Закрыть карточку' }).click()
    await sewer.locator('.acard').waitFor({ state: 'detached' })

    // Оплата: администратору одно событие вместе со стадией, мастеру — только стадия. Сумм нет.
    await settle(id)
    await soon(boss, async () => await heard(boss) === 1, 'сигнал об оплате')
    const [top] = (await bell(admin)).events
    assert.deepEqual([top.text, top.url, top.fresh], ['Оплата получена, стадия «В работе»', '/atelier/orders/' + id, true])
    assert.equal((await bell(admin)).events.filter(e => e.garment === 'Звонок ' + tag).length, 1)
    assert.deepEqual((await bell(master)).events[0].text, 'Новая стадия: «В работе»')
    assert.deepEqual(Object.keys(top).sort(), ['at', 'customer', 'fresh', 'garment', 'id', 'text', 'url'])

    // Две вкладки одного сотрудника: сигналит одна. Часы у вкладок общие, поэтому первой может узнать любая.
    const twin = await clocked(await boss.context().newPage())
    await start(twin)
    await twin.locator('.tools').click({ position: { x: 700, y: 5 } })
    const both = async () => await heard(boss) + await heard(twin)
    const loud = await both()
    await move(master, id, 'fitting')
    for (const page of [boss, twin]) await soon(page, async () => await column(page, 'order' + id) === 'Ожидается примерка', 'доска в обеих вкладках')
    await passed(boss)
    assert.equal(await both(), loud + 1)
    await twin.close()

    // Перенос: пока карточку держат, доска не меняется. Отпустили — догоняет.
    const [slow, other] = [await make('Перенос ' + tag), await make('Соседний ' + tag)]
    await passed(boss)
    await soon(boss, async () => await spot(boss, 'order' + slow).count() === 1, 'свои новые заказы на доске')
    await spot(boss, 'order' + slow).locator('.bc-title').hover()
    await boss.mouse.down()
    const work = await boss.getByRole('region', { name: 'Ожидается примерка' }).boundingBox()
    await boss.mouse.move(work.x + 40, work.y + 200, { steps: 6 })
    await boss.clock.runFor(50)
    await boss.locator('.carried').waitFor()
    await move(master, other, 'ready')
    const signals = await heard(boss)
    await soon(boss, async () => await heard(boss) === signals + 1, 'сигнал во время переноса')
    await boss.clock.runFor(3000)
    assert.deepEqual([await boss.locator('.carried').count(), await column(boss, 'order' + other)], [1, 'В работе'])
    await boss.mouse.move(work.x + 60, work.y + 220)
    await boss.mouse.up()
    await until(async () => (await byId(admin, slow)).stage === 'fitting')
    await soon(boss, async () => await column(boss, 'order' + other) === 'Готово к выдаче' && await column(boss, 'order' + slow) === 'Ожидается примерка', 'доска после переноса')

    // Набранное в карточке: новое слышно, но карточку под руками не меняем. Дописали — обновилась.
    await boss.goto(base + '/orders/' + slow)
    await boss.locator('.acard').waitFor()
    await boss.locator('.acard .say textarea').fill('Недописанное')
    await move(master, slow, 'work')
    const now = async () => boss.locator('.acard select.stage').inputValue()
    await soon(boss, async () => (await bell(admin)).events[0].garment === 'Перенос ' + tag, 'событие о заказе')
    await passed(boss)
    assert.deepEqual([await now(), await boss.locator('.acard .say textarea').inputValue()], ['fitting', 'Недописанное'])
    await boss.locator('.acard .say textarea').fill('')
    await soon(boss, async () => await now() === 'work', 'карточка обновилась')
    // Сообщение: в открытой карточке оно сразу в ленте. Автор уведомления не получает.
    const say = async (page, order, text) => assert.equal(await post(page, '/orders/' + order + '/messages', { uuid: randomUUID(), text }), 200)
    await say(master, slow, inner + ' первое')
    await soon(boss, async () => await boss.locator('.feed').getByText('первое').count() === 1, 'сообщение в ленте')
    await say(master, slow, inner + ' второе')
    const talk = (await bell(admin)).events.filter(e => e.text === 'Новое сообщение' && e.garment === 'Перенос ' + tag)
    assert.equal(talk.length, 1) // Несколько подряд об одном заказе — одна строка.
    assert(!JSON.stringify(await bell(admin)).includes(inner))
    assert(!(await bell(master)).events.some(e => e.text === 'Новое сообщение' && e.garment === 'Перенос ' + tag))

    // Событие между загрузкой страницы и первой проверкой: сигнала о нём нет, но карточка его догоняет.
    let release
    const held = new Promise(resolve => { release = resolve })
    await boss.route('**/atelier/bell', async route => { await held; await route.continue() }, { times: 1 })
    await boss.goto(base + '/orders/' + slow)
    assert.equal(await now(), 'work')
    await move(master, slow, 'fitting')
    release()
    await soon(boss, async () => await now() === 'fitting', 'карточка догнала событие')
    await move(master, slow, 'work')

    // Примерка: ответ клиента слышат оба.
    const visits = '/orders/' + id + '/meetings'
    assert.equal(await post(admin, visits, { starts_at: '2031-05-01T15:00' }), 302)
    const meeting = (await byId(admin, id)).meetings.at(-1).id
    assert.equal(await post(admin, '/orders/' + id + '/email', { email: payerMail }), 302)
    const answer = data => post(payer, '/kabinet/orders/' + id + '/meetings/' + meeting, data)
    assert.equal(await answer({ action: 'confirm', from: 'proposed' }), 302)
    for (const page of [admin, master]) assert.equal((await bell(page)).events[0].text, 'Примерка подтверждена')
    assert.equal(await answer({ action: 'request', from: 'confirmed', note: 'Позже' }), 302)
    for (const page of [admin, master]) assert.equal((await bell(page)).events[0].text, 'Просят перенести примерку')

    // Согласование: у мастера заказ исчезает с доски и из списка молча, из открытой карточки страница выходит сама.
    await sewer.goto(base + '/orders/' + slow)
    await sewer.locator('.acard').waitFor()
    await sewer.locator('.acard h2').click()
    await passed(sewer)
    const quiet = await heard(sewer)
    await move(admin, slow, 'talk')
    await soon(sewer, async () => sewer.url() === base + '/orders', 'карточка закрылась')
    await sewer.getByText('Заказ больше недоступен').waitFor()
    assert.deepEqual([await spot(sewer, 'order' + slow).count(), await heard(sewer)], [0, quiet])
    assert(!(await bell(master)).events.some(e => e.garment === 'Перенос ' + tag))
    await move(admin, slow, 'work')
    assert(!(await bell(master)).events.some(e => /Согласование/.test(e.text)))
    // Завершение — тоже перевод: отмену и выдачу видят другие.
    assert.equal(await post(admin, '/orders/' + slow + '/cancel', { reason: 'Передумали' }), 302)
    assert.equal((await bell(master)).events[0].text, 'Заказ отменён')

    // Заявка: администратору сигнал, строка и письмо, мастеру ничего — ни в HTML, ни в JSON. Слов из формы в письме нет.
    const guest = await fresh()
    const form = (await (await guest.request.get(base + '/zayavka', { headers: { 'X-Inertia': 'true' } })).json()).props
    await guest.waitForTimeout(3100)
    const apply = garment => post(guest, '/zayavka', { uuid: randomUUID(), started: form.started, consent_pd: true, service: 'custom', customer: 'Секретова',
      phone: '+7 900 000-00-78', email: 'zvonok-' + tag + '@example.test', garment })
    await guest.goto(base + '/zayavka')
    await boss.goto(base + '/orders')
    await boss.locator('.tools').click({ position: { x: 700, y: 5 } })
    await Promise.all([passed(boss), passed(sewer)])
    const [rang, before] = [await heard(boss), await heard(sewer)]
    assert.equal(await apply('Заявка ' + tag), 302)
    await soon(boss, async () => await heard(boss) === rang + 1, 'сигнал о заявке')
    const { requests } = (await (await admin.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props
    const lead = requests.find(r => r.garment === 'Заявка ' + tag)
    await soon(boss, async () => await spot(boss, 'request' + lead.id).count() === 1, 'заявка на доске')
    for (const text of [await source(master, '/orders'), JSON.stringify(await bell(master)), await (await master.request.get(base + '/orders/fresh', { headers: { 'X-Inertia': 'true' } })).text()]) {
      assert(!/Секретова|Новая заявка|Оплата получена|"billing"|"email"|admin_notes/.test(text))
    }
    await passed(sewer)
    assert.equal(await heard(sewer), before)
    await button(boss).click()
    await rows(boss).first().getByText('Новая заявка').waitFor()
    await rows(boss).first().click()
    await until(async () => boss.url() === base + '/requests/' + lead.id)
    await boss.getByRole('link', { name: 'Закрыть карточку' }).click()

    // Письма о заявках: по одному администраторам, не больше 20 за сутки. О разобранной не пишем. День в будущем — чтобы не мешали прошлые прогоны.
    const day = new Date(Math.floor(Date.now() / 864e5 + 400 + Math.random() * 3000) * 864e5 + 5 * 36e5)
    await notify(new Date(day - 3 * 864e5))
    const letters = () => mails('admin@atelier.test').filter(entry => qp(entry).includes('Поступила новая заявка №'))
    // Без Message-ID: в его случайных цифрах изредка встречается и «900».
    const letter = qp(letters().at(-1).replace(/^Message-ID:.*$/m, ''))
    assert(letter.includes('/atelier/requests/' + lead.id), letter)
    assert(!/Секретова|zvonok|900/.test(letter), letter)
    const known = letters().length
    assert.equal(await apply('Разобрана ' + tag), 302)
    const taken = (await bell(admin)).events[0].url.split('/').at(-1)
    assert.equal(await post(admin, '/requests/' + taken + '/status', { from: 'new', to: 'talk' }), 302)
    for (let i = 0; i < 21; i++) assert.equal(await apply('Поток ' + i + ' ' + tag), 302)
    await notify(day)
    assert.equal(letters().length, known + 20)
    const flood = (await (await admin.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props.requests
    assert.deepEqual(flood.find(r => r.garment === 'Поток 20 ' + tag).notices.filter(n => n.title.startsWith('Команде')).map(n => [n.state, n.error]),
      [['skipped', 'За сутки уже ушло 20 писем о новых заявках']])
    // Много нового: в списке 20 строк, число настоящее. Ссылка из письма после входа ведёт в заявку.
    const many = await bell(admin)
    assert.equal(many.events.length, 20)
    assert(many.unread > 20)
    await guest.goto(base + '/requests/' + lead.id)
    await guest.getByLabel('Почта').fill('admin@atelier.test')
    await guest.getByLabel('Пароль').fill('demo-admin')
    await guest.getByText('Войти').click()
    await guest.waitForURL(base + '/requests/' + lead.id)

    // Телефон: список снизу, шире экрана ничего нет. Звук выключается и остаётся выключенным после обновления.
    const phone = await window2(admin, { width: 360, height: 760 })
    await start(phone)
    await until(async () => await count(phone) === many.unread)
    await button(phone).click()
    await rows(phone).nth(19).waitFor()
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.menu').scrollWidth <= innerWidth))
    const mute = phone.getByRole('menuitemcheckbox', { name: /^Звук/ })
    assert.equal(await mute.getAttribute('aria-checked'), 'true')
    await mute.click()
    await phone.getByText('выключен', { exact: true }).waitFor()
    await phone.keyboard.press('Escape')
    await start(phone)
    await phone.locator('.tools').click({ position: { x: 5, y: 5 } })
    await move(master, id, 'work')
    await soon(phone, async () => await count(phone) === 1, 'счётчик без звука')
    assert.equal(await heard(phone), 0)
    await button(phone).click()
    await phone.getByRole('menuitemcheckbox', { name: /^Звук/ }).click()
    assert.equal(await heard(phone), 1) // Включили — сразу слышно, как он звучит.
    await phone.keyboard.press('Escape')
    // Из карточки с набранным список без вопроса не уводит.
    await phone.goto(base + '/orders/' + id)
    await phone.locator('.acard .say textarea').fill('Не терять')
    await button(phone).click()
    phone.once('dialog', dialog => dialog.dismiss())
    await rows(phone).nth(1).click()
    await phone.waitForTimeout(200)
    assert.deepEqual([phone.url(), await phone.locator('.acard .say textarea').inputValue()], [base + '/orders/' + id, 'Не терять'])
    await phone.context().close()

    // Новый сотрудник видит прежние события, но непрочитанных у него нет. Фоновый запрос не стирает одноразовую ссылку.
    assert.equal(await post(admin, '/staff', { name: 'Новый Мастер', email: 'zvonok-' + tag + '@example.test', role: 'master' }), 302)
    await bell(admin)
    const { link } = (await (await admin.request.get(base + '/staff', { headers: { 'X-Inertia': 'true' } })).json()).props
    const rookie = await fresh()
    await rookie.goto(base + new URL(link.url).pathname.replace('/atelier', ''))
    await rookie.getByLabel('Пароль, не короче 10 символов').fill('novy-master-1')
    await rookie.getByLabel('Пароль ещё раз').fill('novy-master-1')
    await rookie.getByRole('button', { name: 'Задать пароль' }).click()
    await rookie.getByRole('heading', { name: 'Заказы' }).waitFor()
    const news = await bell(rookie)
    assert.deepEqual([news.unread, news.events.length > 0, news.events.some(e => e.fresh)], [0, true, false])
    await rookie.context().close()

    // Гостю и клиенту колокольчик закрыт. Вышли — в этой же вкладке прежних событий нет. Вход закончился — страница сама ведёт ко входу.
    for (const page of [payer]) for (const path of ['/bell', '/orders/fresh']) assert.equal((await page.request.get(base + path, { headers: { Accept: 'application/json' } })).status(), 401)
    await guest.goto(base + '/orders')
    await guest.getByRole('button', { name: 'Выйти' }).click()
    await guest.waitForURL(base + '/login')
    await guest.getByLabel('Почта').fill('master@atelier.test')
    await guest.getByLabel('Пароль').fill('demo-master')
    await guest.getByText('Войти').click()
    await guest.getByRole('heading', { name: 'Заказы' }).waitFor()
    await button(guest).click()
    await rows(guest).first().waitFor()
    assert.equal(await rows(guest).getByText('Новая заявка').count(), 0)
    await boss.context().clearCookies()
    await soon(boss, async () => boss.url() === base + '/login', 'экран входа')
    assert.deepEqual(errors, [])
    for (const page of [guest, boss, sewer]) await page.context().close()
  }

  if (part('receipts')) {
    // Чеки. До сих пор они были выключены: в запросах к ЮKassa их нет.
    const late = await crmless('Оплата без чека')
    await settle(late)
    assert(kassa.bodies.length > (process.env.ATELIER_PART ? 0 : 10) && kassa.bodies.every(body => !('receipt' in body)))
    assert(!kassa.log.some(line => line.includes('/v3/receipts')))
    // Включить чеки без налогового режима, без НДС или с НДС 0% нельзя.
    for (const bad of ['on', 'on,2', 'on,,1', 'on,2,2', 'on,9,1', 'yes,2,1']) {
      await assert.rejects(promisify(execFile)('php', ['artisan', 'atelier:payments'], { env: { ...env, ATELIER_TEST_RECEIPTS: bad } }), undefined, bad)
    }
    // Второй сервер на той же базе, с чеками: УСН «доходы», НДС 5% — видно, что ставка предоплаты расчётная.
    const receiptEnv = { ...env, ATELIER_TEST_RECEIPTS: 'on,2,7' }
    const free = createServer()
    await new Promise(resolve => free.listen(0, '127.0.0.1', resolve))
    const address = '127.0.0.1:' + free.address().port
    await new Promise(resolve => free.close(resolve))
    receiptServer = spawn('php', ['-S', address, '-t', 'public', 'public/index.php'], { env: receiptEnv, stdio: 'ignore' })
    const plain = base
    base = 'http://' + address + '/atelier'
    await until(async () => (await fetch(base + '/up').catch(() => null))?.status === 200)

    const cron = async (minutes = 0, using = receiptEnv) => promisify(execFile)('php', ['artisan', 'atelier:payments',
      '--at=' + new Date(Date.now() + minutes * 60000).toISOString()], { env: using })
    const place = async (name, fields = {}) => {
      const garment = 'Чек: ' + name + ' ' + tag
      assert.equal(await post(admin, '/orders', { customer: 'Тест Чекова', phone: '+70000000077', email: 'chek-' + tag + '@example.test', garment,
        service: 'pattern', due: '2031-05-14', price: '34000', deposit: '17000', ...fields }), 302)
      return (await queue(admin)).find(o => o.garment === garment).id
    }
    const ready = id => go(id, 'ready')
    const mark = (id, name) => post(admin, '/orders/' + id + '/handover', { mark: name })
    const unmark = async id => post(admin, '/orders/' + id + '/handover/undo',
      { field: 'handover_state', change: (await byId(admin, id)).handover.undo.handover_state.id })
    const lines = receipt => receipt.items.map(i => [i.description, i.amount.value, i.vat_code, i.payment_mode])
    const states = async id => (await billing(id)).receipts.map(r => [r.kind, r.amount, r.state])
    const closings = from => kassa.receipts.slice(from).filter(r => r.items[0].payment_mode === 'full_payment' && r.type === 'payment')

    // Предоплата: чек уходит вместе с платежом, доставка отдельной строкой.
    const id = await place('платье')
    await settle(id)
    assert.deepEqual(kassa.bodies.at(-1).receipt, { customer: { email: payerMail }, tax_system_code: 2, items: [{
      description: 'Пошив по готовым лекалам. Этап 1: материалы, лекала и раскрой. Заказ № ' + id, quantity: 1, measure: 'piece',
      amount: { value: '17000.00', currency: 'RUB' }, vat_code: 9, payment_mode: 'full_prepayment', payment_subject: 'service' }] })
    await ready(id)
    assert.equal(await post(admin, '/orders/' + id + '/handover/method', { method: 'delivery' }), 302)
    kassa.receipt = 'pending'
    await settle(id, '500')
    assert.deepEqual(lines(kassa.bodies.at(-1).receipt), [
      ['Пошив по готовым лекалам. Этап 2: сборка, примерки и отделка. Заказ № ' + id, '17000.00', 9, 'full_prepayment'],
      ['Доставка изделия. Заказ № ' + id, '500.00', 9, 'full_prepayment']])
    assert.deepEqual(await states(id), [['payment', 1700000, 'succeeded'], ['payment', 1750000, 'pending']])
    kassa.payments.at(-1).receipt_registration = kassa.receipts.at(-1).status = kassa.receipt = 'succeeded'
    await cron()
    assert.deepEqual((await states(id))[1], ['payment', 1750000, 'succeeded'])

    // Ошибочная отметка: чек ждёт 10 минут, отмена его снимает.
    const before = kassa.receipts.length
    assert.equal(await mark(id, 'send'), 302)
    assert.deepEqual((await states(id)).slice(2), [['closing', 1700000, 'new'], ['closing', 1750000, 'new']])
    await cron(9)
    assert.equal(await unmark(id), 302)
    await cron(11)
    assert.deepEqual([kassa.receipts.length, (await states(id)).length], [before, 2])
    // Передали в доставку. Ответ потерялся, ключ забыт: чек находится поиском, второго нет. С выключенными чеками он ждёт.
    assert.equal(await mark(id, 'send'), 302)
    await cron(11, env)
    assert.equal(kassa.receipts.length, before)
    kassa.fault = 'lost'
    await cron(11)
    assert.equal(kassa.receipts.length, before + 2)
    assert.deepEqual((await states(id)).slice(2).map(s => s[2]), ['new', 'new'])
    kassa.fault = null
    kassa.keys.clear()
    for (let i = 0; i < 2; i++) await cron(12)
    assert.equal(kassa.receipts.length, before + 2)
    assert.deepEqual((await states(id)).slice(2), [['closing', 1700000, 'succeeded'], ['closing', 1750000, 'succeeded']])
    assert.deepEqual(closings(before).map(lines), [
      [['Пошив по готовым лекалам. Этап 1: материалы, лекала и раскрой. Заказ № ' + id, '17000.00', 7, 'full_payment']],
      [['Пошив по готовым лекалам. Этап 2: сборка, примерки и отделка. Заказ № ' + id, '17000.00', 7, 'full_payment'],
        ['Доставка изделия. Заказ № ' + id, '500.00', 7, 'full_payment']]])
    assert.deepEqual(closings(before).map(r => r.settlements), ['17000.00', '17500.00']
      .map(value => [{ type: 'prepayment', amount: { value, currency: 'RUB' } }]))
    // Чек «полный расчёт» ушёл: заказ больше не открыть, причина словами (#67).
    assert.match((await byId(admin, id)).blocks.talk, /полный расчёт/)
    for (const to of ['talk', 'work']) assert.equal(await post(admin, '/orders/' + id + '/stage', { from: 'done', to }), 422)
    assert.equal(kassa.bodies.at(-1).customer.email, 'chek-' + tag + '@example.test')
    // Отметку вернули и поставили снова: чек уже есть, второй не уходит. Отмена после него возвращает «полный расчёт».
    assert.equal(await unmark(id), 302)
    assert.equal(await mark(id, 'send'), 302)
    await cron(30)
    assert.equal(kassa.receipts.length, before + 2)
    assert.equal(await unmark(id), 302)
    const back = async (order, withheld) => post(admin, '/orders/' + order + '/refunds',
      { withheld, available: (await billing(order)).refundable, reason: 'Ткань' })
    assert.equal(await post(admin, '/orders/' + id + '/cancel', { reason: 'Отказ' }), 302)
    assert.equal(await back(id, '5000'), 302)
    assert.deepEqual(kassa.bodies.slice(-2).map(b => b.receipt && lines(b.receipt).map(l => l.slice(1))),
      [undefined, [['12000.00', 7, 'full_payment']]])
    assert.deepEqual((await states(id)).slice(4), [['refund', 1750000, 'succeeded'], ['refund', 1200000, 'succeeded']])

    // Возврат до выдачи: доставка возвращается первой, целый платёж — без данных чека, остаток — снова с чеком.
    const dropped = await place('отмена')
    assert.equal(await post(admin, '/orders/' + dropped + '/handover/method', { method: 'delivery' }), 302)
    await settle(dropped)
    await ready(dropped)
    await settle(dropped, '500')
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: 'Отказ' }), 302)
    assert.equal(await back(dropped, '33000'), 302)
    assert.deepEqual(lines(kassa.bodies.at(-1).receipt).map(l => l.slice(1)), [['1000.00', 9, 'full_prepayment'], ['500.00', 9, 'full_prepayment']])
    // Удержанное закрывает чек «полный расчёт». Решили вернуть ещё до его отправки — он пересчитывается.
    assert.deepEqual((await states(dropped)).slice(3), [['closing', 1700000, 'new'], ['closing', 1600000, 'new']])
    assert.equal(await back(dropped, '5000'), 302)
    assert.deepEqual(kassa.bodies.slice(-2).map(b => lines(b.receipt).map(l => l.slice(1))),
      [[['16000.00', 9, 'full_prepayment']], [['12000.00', 9, 'full_prepayment']]])
    assert.deepEqual((await states(dropped)).slice(2), [['refund', 150000, 'succeeded'], ['refund', 1600000, 'succeeded'], ['refund', 1200000, 'succeeded'],
      ['closing', 500000, 'new']])
    await cron()
    assert.deepEqual([lines(kassa.bodies.at(-1)).map(l => l.slice(1)), kassa.bodies.at(-1).settlements[0].amount.value],
      [[['5000.00', 7, 'full_payment']], '5000.00'])
    // Возврат после закрывающего чека — уже «полный расчёт», второго закрывающего нет.
    for (const [withheld, value] of [['3000', '2000.00'], ['1000', '2000.00']]) {
      assert.equal(await back(dropped, withheld), 302)
      assert.deepEqual(lines(kassa.bodies.at(-1).receipt).map(l => l.slice(1)), [[value, 7, 'full_payment']])
    }
    await cron(30)
    assert.equal((await states(dropped)).filter(s => s[0] === 'closing').length, 1)

    // Удержали всё: чек уходит после выдачи, отмена отметки его снимает.
    const kept = await place('удержано', { service: 'repair', price: '1000', deposit: '0' })
    await ready(kept)
    await settle(kept)
    assert.equal(await post(admin, '/orders/' + kept + '/cancel', { reason: 'Отказ' }), 302)
    await cron(30)
    assert.equal((await states(kept)).length, 1)
    assert.equal(await mark(kept, 'issue'), 302)
    assert.equal((await states(kept)).length, 2)
    assert.equal(await unmark(kept), 302)
    assert.equal((await states(kept)).length, 1)
    // Отдали, но сразу решили вернуть часть: чек на остаток от выдачи уже не зависит.
    assert.equal(await mark(kept, 'issue'), 302)
    kassa.refund = 'pending'
    assert.equal(await back(kept, '300'), 302)
    assert.equal((await states(kept)).length, 1)
    kassa.refunds.at(-1).status = kassa.refund = 'succeeded'
    await cron()
    assert.equal(await unmark(kept), 302)
    await cron()
    assert.deepEqual((await states(kept)).filter(s => s[0] === 'closing'), [['closing', 30000, 'succeeded']])
    const whole = await place('ремонт целиком', { service: 'repair', price: '1000', deposit: '0' })
    await ready(whole)
    await settle(whole)
    assert.deepEqual(lines(kassa.bodies.at(-1).receipt), [['Ремонт и подгонка. Заказ № ' + whole, '1000.00', 9, 'full_prepayment']])
    // Стоимость выросла после оплаты: у доплаты свой чек, прежний не меняется.
    const dearer = await place('доплата', { service: 'repair', price: '1000', deposit: '0' })
    await ready(dearer)
    await settle(dearer)
    assert.equal(await post(admin, '/orders/' + dearer + '/price', { price: '1200', deposit: '0' }), 302)
    await settle(dearer)
    assert.deepEqual(lines(kassa.bodies.at(-1).receipt), [['Ремонт и подгонка. Заказ № ' + dearer, '200.00', 9, 'full_prepayment']])
    assert.deepEqual(await states(dearer), [['payment', 100000, 'succeeded'], ['payment', 20000, 'succeeded']])
    assert.equal(await post(admin, '/orders/' + whole + '/cancel', { reason: 'Отказ' }), 302)
    assert.equal(await back(whole, '0'), 302)
    assert(!('receipt' in kassa.bodies.at(-1)))

    // Отказ в чеке виден администратору, повтор не создаёт лишнего. Мастер чеков не видит.
    const repair = await place('ремонт', { service: 'repair', price: '1000', deposit: '0' })
    await ready(repair)
    await settle(repair)
    assert.equal(await mark(repair, 'issue'), 302)
    kassa.receipt = 'reject'
    await cron(11)
    assert.deepEqual((await states(repair)).at(-1), ['closing', 100000, 'failed'])
    kassa.receipt = 'canceled'
    const resend = async () => post(admin, '/orders/' + repair + '/receipts/' + (await billing(repair)).receipts.at(-1).id + '/retry', {})
    assert.equal(await resend(), 302)
    assert.equal((await billing(repair)).receipts.at(-1).error, 'Касса не смогла зарегистрировать чек')
    kassa.receipt = 'succeeded'
    await open(admin, 'Чек: ремонт ' + tag)
    assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await admin.locator('.acard').getByRole('button', { name: 'Отправить чек снова' }).click()
    await until(async () => (await states(repair)).at(-1)[2] === 'succeeded')
    const total = kassa.receipts.length
    assert.equal(await resend(), 302)
    await cron(30)
    assert.equal(kassa.receipts.length, total)
    assert(!/receipts|full_payment/.test(await (await master.request.get(base + '/orders')).text()))

    // Чек предоплаты завис на сутки: видно администратору. Зарегистрированный позже закрывает повторная проверка,
    // оформленный прямо в кассе — отметка администратора.
    const stuck = await place('завис', { service: 'repair', price: '1000', deposit: '0' })
    await ready(stuck)
    kassa.receipt = 'pending'
    await settle(stuck)
    await cron(1439)
    assert.deepEqual(await states(stuck), [['payment', 100000, 'pending']])
    await cron(1441)
    assert.match((await billing(stuck)).receipts[0].error, /за сутки/)
    kassa.payments.at(-1).receipt_registration = kassa.receipt = 'succeeded'
    assert.equal(await post(admin, '/orders/' + stuck + '/receipts/' + (await billing(stuck)).receipts[0].id + '/retry', {}), 302)
    assert.deepEqual(await states(stuck), [['payment', 100000, 'succeeded']])
    kassa.receipt = 'canceled'
    const byHand = await place('вручную', { service: 'repair', price: '1000', deposit: '0' })
    await ready(byHand)
    await settle(byHand)
    await cron()
    assert.deepEqual(await states(byHand), [['payment', 100000, 'failed']])
    await open(admin, 'Чек: вручную ' + tag)
    await admin.locator('.acard').getByRole('button', { name: 'Чек оформлен в кассе вручную' }).click()
    await until(async () => (await states(byHand))[0][2] === 'manual')
    await cron(1441)
    assert.deepEqual(await states(byHand), [['payment', 100000, 'manual']])
    kassa.receipt = 'succeeded'

    // Оплата прошла, когда чеков не было: закрывать нечего.
    assert.equal(await mark(late, 'issue'), 302)
    assert.deepEqual(await states(late), [])
    base = plain
    await admin.goto(base + '/orders')
  }

  // Переписка сотрудников не ушла ни в письма, ни в RetailCRM.
  await notify(later())
  assert(!readFileSync(mailLog, 'utf8').includes(inner) && !JSON.stringify([crm.orders, crm.log]).includes(inner))

  // Выход завершает сессию на сервере: прежняя cookie не действует, сессия мастера не затронута.
  const adminCookies = await admin.context().cookies()
  await admin.getByText('Выйти').click()
  await admin.getByText('Вход в ателье').waitFor()
  assert.equal((await admin.request.get(base + '/orders', { maxRedirects: 0 })).status(), 302)
  const replay = await browser.newContext()
  await replay.addCookies(adminCookies)
  assert.equal((await replay.request.get(base + '/orders', { maxRedirects: 0 })).status(), 302)
  await replay.close()
  assert((await queue(master)).length > 0)
  assert.deepEqual(readFileSync('database/demo.sqlite'), demo)
  console.log(process.env.ATELIER_PART ? 'OK: часть ' + process.env.ATELIER_PART : 'OK: health check, admin create, service, stage transitions, order notes and photos, repair skips, undo, master stage moves, history, stages of payment, invoices, delivery, terms, YooKassa payment, left and expired payment, lost reply, repeated and forged notifications, missed notification, no handover before payment, cancel and restore, refunds with withholding, lost and rejected refunds, refunds and totals in RetailCRM, validation, fittings with reschedule, outcome, no-show, pickup, delivery, inbound repair, freeze, master mobile queue, HTML/JSON, 403, CSRF, staff invite, role, block, password link, sessions, logout replay, request form with files, UTM, consents, duplicates, spam, file rights, order from request, client cabinet by email code, own orders only, confirm and reschedule, attempts, resend, email change, Russian date field, request form for a signed-in client, expired session, RetailCRM order, statuses in order, separate payments, no duplicates after lost replies, manual retry, customer match and choice, notices once per public change, invoice notice, reminder, team, mail failure and retry, staff bell, sound and self-refreshing board, new request letters, receipts off by default, receipt settings, prepayment, closing, withheld and refund receipts, lost, rejected, stuck and manual receipts, demo DB unchanged')
} finally {
  await browser?.close()
  server.kill()
  receiptServer?.kill()
  crm.close()
  kassa.close()
}
