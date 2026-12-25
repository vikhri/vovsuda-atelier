import { chromium } from 'playwright'
import { execFile, spawn, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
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
kassa.back = base + '/oplata'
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
  /** Счёт и оплата без экрана: на время оплаты заказ получает почту плательщицы. */
  const settle = async (id, delivery) => {
    const { email } = (await queue(admin)).find(o => o.id === id)
    assert.equal(await post(admin, '/orders/' + id + '/email', { email: payerMail }), 302)
    assert.equal(await bill(id, delivery), 302)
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
  const byId = async (page, id) => (await queue(page)).find(o => o.id === id)
  /** Карточка заказа по его адресу. */
  const open = async (page, title) => {
    const { id } = (await queue(page)).find(o => o.garment === title)
    await page.goto(base + '/orders/' + id)
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    return page.locator('.acard')
  }
  const tag = randomUUID().slice(0, 8)
  const crmless = async name => {
    const garment = name + ' ' + tag
    assert.equal(await post(admin, '/orders', { customer: 'Тест Отменова', phone: '+70000000012', email: payerMail, garment,
      service: 'repair', due: '2031-07-01', price: '1000', deposit: '0' }), 302)
    const { id } = (await queue(admin)).find(o => o.garment === garment)
    assert.equal(await post(admin, '/orders/' + id + '/stage', { from: 'sewing', to: 'ready' }), 302)
    return id
  }
  const notify = async (at, extra = {}) => (await promisify(execFile)('php', ['artisan', 'atelier:notify', '--limit=5000',
    ...(at ? ['--at=' + at.toISOString()] : [])], { env: { ...env, ...extra } })).stdout
  const later = (minutes = 11) => new Date(Date.now() + minutes * 60000)
  // ATELIER_PART запускает одну часть: main, cabinet, apply, crm, notices или receipts. Без неё идут все подряд.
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
  await admin.getByLabel('Вид услуги').selectOption('repair')
  assert.equal(await admin.getByLabel('Первый этап').count(), 0)
  for (const [field, value] of Object.entries({
    'Имя и фамилия': 'Тест Примерова', 'Телефон': '+70000000000',
    'Изделие': garment, 'Дата выдачи': '2031-05-14', 'Стоимость': '13000,51',
    'Почта клиента': payerMail, 'Заметки': 'Проверить рукав',
  })) await admin.getByLabel(field).fill(value)
  await admin.getByText('Создать заказ').click()
  await admin.getByRole('heading', { name: garment }).waitFor()
  const find = async () => (await queue(admin)).find(o => o.garment === garment)
  const initial = await find()
  assert.deepEqual([initial.billing.price, initial.billing.deposit, initial.billing.balance, initial.billing.staged],
    [1300051, 0, 1300051, false])
  assert.equal(admin.url(), base + '/orders/' + initial.id)
  assert.deepEqual(initial.billing.payments, [])
  assert.equal(initial.service, 'repair')
  assert.equal(initial.stage, 'sewing')
  assert.deepEqual(initial.history.map(h => [h.from_stage, h.to_stage, h.author]),
    [[null, 'sewing', 'admin@atelier.test']])
  assert.equal(await post(admin, '/orders', {
    ...initial, price: '100', deposit: '0', service: 'tailoring',
  }), 422)
  assert.equal(await post(admin, '/orders', {
    ...initial, service: 'pattern', price: '100', deposit: '100',
  }), 422)
  // Ручной отметки об оплате нет, счёт за ремонт — только когда вещь готова.
  const path = '/orders/' + initial.id + '/invoices'
  assert.equal(await post(admin, '/orders/' + initial.id + '/payments', { uuid: randomUUID(), amount: '100' }), 404)
  assert.match(initial.billing.offer.reason, /когда вещь готова/)
  assert.equal(await post(admin, path, { kind: 'full', work: 1300051, delivery: '0' }), 422)
  await signIn(payer, payerMail)
  assert.equal((await find()).stage, 'sewing')
  const stagePath = '/orders/' + initial.id + '/stage'
  /** Смена стадии в карточке: выбор из списка. */
  const moveTo = async (page, title, count) => {
    await page.locator('.acard').getByRole('combobox', { name: 'Стадия' }).selectOption({ label: title })
    await page.waitForFunction(n => document.querySelectorAll('.story li').length === n, count)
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
  assert.deepEqual([staged.billing.balance, staged.billing.offer], [1300051, { kind: 'full', work: 1300051 }])

  const pattern = garment + ' по лекалам'
  assert.equal(await post(admin, '/orders', {
    ...initial, garment: pattern, price: '100', deposit: '50', service: 'pattern', email: 'x-' + payerMail,
  }), 302)
  const plain = (await queue(admin)).find(o => o.garment === pattern)
  assert.deepEqual([plain.stage, plain.moves, plain.undo], ['sewing', ['fixes', 'finishing'], null])
  assert.equal(await post(admin, '/orders/' + plain.id + '/stage', { from: 'sewing', to: 'ready' }), 422)
  assert.equal(await post(admin, '/orders/' + plain.id + '/stage/undo', { change: 1 }), 422)

  // Список на телефоне: фильтр по стадиям, поиск, карточка по своему адресу, «Назад» и кнопка «Заказы».
  await master.getByRole('button', { name: 'Обновить' }).click()
  const row = (page, order) => page.locator(`[data-card=order${order.id}]`)
  const title = (page, order) => row(page, order).getByRole('link', { name: order.garment, exact: true })
  const filter = async (page, name) => {
    await page.locator('.pick-stage').click()
    await page.getByRole('menuitemradio', { name }).click()
  }
  await row(master, plain).waitFor()
  await master.locator('.pick-stage').click()
  assert.deepEqual((await master.getByRole('menuitemradio').allTextContents()).map(text => text.replace(/\d+/, '').trim()),
    ['Все стадии', 'В пошиве', 'Вносим правки', 'Финальная отделка', 'Готово к выдаче', 'Закрытые'])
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
  // Два возврата подряд, затем переводы из карточки.
  for (let i = 0; i < 2; i++) assert.equal(await post(master, stagePath + '/undo', { change: (await find()).undo.id }), 302)
  await master.reload()
  await moveTo(master, 'Готово к выдаче', 7)
  await moveTo(master, 'Вносим правки', 8)
  assert.equal(await masterCard.locator('select.stage').inputValue(), 'fixes')
  assert.equal(await post(master, stagePath + '/undo', { change: staged.undo.id }), 302)
  const reworked = await find()
  assert.equal(reworked.stage, 'fixes')
  assert.deepEqual(reworked.history.slice(4).map(h => [h.from_stage, h.to_stage, h.revert, h.author]), [
    ['ready', 'fixes', true, 'master@atelier.test'], ['fixes', 'finishing', true, 'master@atelier.test'],
    ['finishing', 'ready', false, 'master@atelier.test'], ['ready', 'fixes', false, 'master@atelier.test'],
  ])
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
  await fit.getByLabel('Время следующей примерки').fill('2031-05-01T15:00')
  await fit.getByRole('button', { name: 'Предложить время' }).click()
  await until(async () => (await meeting())?.status === 'proposed')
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
  await filter(admin, /^В пошиве/)
  await row(admin, plain).getByText('Просит перенос примерки').waitFor()
  assert.match(await admin.locator('.bcard').first().getAttribute('class'), /urgent/)
  await filter(admin, /^Все стадии/)
  assert(all.findIndex(o => o.id === plain.id) < all.findIndex(o => !o.attention))
  // Мастер назначает и переносит примерки наравне с администратором (#13).
  fit = await open(master, pattern)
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
    ['reschedule', 'proposed', '2031-05-03 11:00', null, 'master@atelier.test'],
  ])
  await fit.getByRole('button', { name: 'Подтверждено клиентом' }).click()
  await until(async () => (await meeting()).status === 'confirmed')
  assert.equal(await post(master, fitPath + '/' + fitting.id + '/outcome', { decision: 'again', outcome: 'Рано' }), 422)

  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Примерка состоялась' }).click()
  await fit.getByLabel('Правки после примерки').fill('Талия −1 см, рукав −1,5 см')
  await fit.getByLabel(/Нужна ещё примерка/).check()
  await fit.getByRole('button', { name: 'Записать итог' }).click()
  // Нужна ещё примерка: форма следующей открывается сразу.
  await fit.getByLabel('Время следующей примерки').waitFor()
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

  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Назначить примерку' }).click()
  await fit.getByLabel('Время следующей примерки').fill('2031-05-08T12:00')
  await fit.getByRole('button', { name: 'Предложить время' }).click()
  await until(async () => (await meeting()).starts_at === '2031-05-08 12:00')
  assert.equal(await status(master, 'confirm'), 302)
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
  // Без полной оплаты изделие не выдаётся: мастер видит только «Ждём оплату».
  await settle(plain.id)
  assert.deepEqual([(await billing(plain.id)).balance, (await billing(plain.id)).offer], [5000, { kind: 'stage2', work: 5000 }])
  for (const page of [master, admin]) assert.equal(await post(page, handPath, { mark: 'issue' }), 422)
  fit = await open(master, pattern)
  await fit.getByText('Ждём оплату. Изделие отдаём').waitFor()
  assert.equal(await fit.getByRole('button', { name: 'Отметить выдачу клиенту' }).count(), 0)
  await settle(plain.id)
  fit = await open(master, pattern)
  await fit.getByRole('button', { name: 'Отметить выдачу клиенту' }).click()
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
  assert.equal(await post(master, repairPath, { mark: 'send' }), 422)
  assert.equal(await post(master, repairPath, { mark: 'issue' }), 422)
  fit = await open(admin, garment)
  await fit.getByText('Ждём оплату. Изделие отдаём').waitFor()
  assert.equal(await post(admin, repairPath, { mark: 'send' }), 422)
  // Доставка входит в последний счёт. Счёт можно отозвать и выставить заново.
  await fit.getByLabel('Доставка, ₽').fill('300')
  await fit.getByRole('button', { name: /Выставить счёт: весь заказ/ }).click()
  await until(async () => (await billing(initial.id)).invoice?.amount === 1330051)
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
    [0, 50000, [[1350051, false]], 'ready'])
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

  {
    // Доска на компьютере: колонки, смена стадии списком и мышью, возврат, карточка поверх доски, клавиатура.
    assert.equal(await post(admin, '/orders', { customer: 'Тест Досочкин', phone: '+70000000044', email: payerMail, garment: 'Доска ' + tag,
      service: 'pattern', due: '2031-07-01', price: '1000', deposit: '500' }), 302)
    const { id } = (await queue(admin)).find(o => o.garment === 'Доска ' + tag)
    const desk = await browser.newPage({ viewport: { width: 1440, height: 760 }, storageState: await master.context().storageState() })
    desk.setDefaultTimeout(6500)
    desk.on('pageerror', console.error)
    await desk.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
    await desk.goto(base + '/orders')
    assert.deepEqual((await desk.locator('.col h2').allTextContents()).map(text => text.replace(/\d+$/, '')),
      ['В пошиве', 'Вносим правки', 'Финальная отделка', 'Готово к выдаче', 'Закрытые'])
    await desk.getByLabel('Поиск').fill('Доска ' + tag)
    const spot = title => desk.getByRole('region', { name: title }).locator(`[data-card=order${id}]`)
    const stageOf = async () => (await byId(admin, id)).stage
    // Список: все стадии, выбрать можно только разрешённые. Стрелка, буква и Escape стадию не меняют, меняет Enter.
    const pick = title => spot(title).getByRole('combobox', { name: 'Стадия' })
    const options = title => pick(title).evaluate(node => [...node.options].map(option => [option.label, option.disabled]))
    assert.deepEqual(await options('В пошиве'),
      [['В пошиве', false], ['Вносим правки', false], ['Финальная отделка', false], ['Готово к выдаче', true]])
    const opened = () => desk.waitForFunction(() => document.querySelector('select:open'))
    const closed = () => desk.waitForFunction(() => !document.querySelector('select:open'))
    let sent = 0
    desk.on('request', request => { if (request.method() === 'POST') sent++ })
    for (const key of ['ArrowDown', 'End', 'a']) {
      await pick('В пошиве').focus()
      await desk.keyboard.press(key)
      await opened()
      await desk.keyboard.press('ArrowDown')
      await desk.keyboard.press('Escape')
      await closed()
    }
    assert.deepEqual([sent, await pick('В пошиве').inputValue(), await stageOf()], [0, 'sewing', 'sewing'])
    await desk.keyboard.press('ArrowDown')
    await opened()
    await desk.keyboard.press('ArrowDown')
    await desk.keyboard.press('ArrowDown')
    await desk.keyboard.press('Enter')
    await spot('Финальная отделка').waitFor()
    assert.deepEqual([desk.url(), await stageOf()], [base + '/orders', 'finishing'])
    await desk.getByText(`Доска ${tag}: «Финальная отделка»`).waitFor()
    // Прежняя стадия — такой же пункт, выбор возвращает последний перевод.
    await pick('Финальная отделка').selectOption({ label: 'В пошиве' })
    await spot('В пошиве').waitFor()
    assert.equal(await stageOf(), 'sewing')
    // Сервер отказал: стадию уже сменили в другом окне. Видна настоящая.
    for (const to of ['fixes', 'finishing']) assert.equal(await post(admin, `/orders/${id}/stage`, { from: await stageOf(), to }), 302)
    await pick('В пошиве').selectOption({ label: 'Вносим правки' })
    await desk.getByText('Стадия уже изменена').waitFor()
    await spot('Финальная отделка').waitFor()
    assert.equal(await pick('Финальная отделка').inputValue(), 'finishing')
    // Связь пропала: выбор не остаётся на экране.
    await desk.route('**/stage', route => route.abort(), { times: 1 })
    desk.removeListener('pageerror', console.error)
    await pick('Финальная отделка').selectOption({ label: 'Готово к выдаче' })
    await desk.getByText('Не сохранилось').waitFor()
    assert.equal(await pick('Финальная отделка').inputValue(), 'finishing')
    desk.on('pageerror', console.error)
    for (let i = 0; i < 2; i++) assert.equal(await post(admin, `/orders/${id}/stage/undo`, { change: (await byId(admin, id)).undo.id }), 302)
    await desk.getByRole('button', { name: 'Обновить' }).click()
    await spot('В пошиве').waitFor()
    // Мышью: в неразрешённую стадию и в «Закрытые» карточка не переезжает.
    for (const [title, text] of [['Готово к выдаче', 'Сразу в эту стадию перевести нельзя'], ['Закрытые', 'Выдачу отмечают в карточке заказа']]) {
      await spot('В пошиве').locator('.bc-title').dragTo(desk.getByRole('region', { name: title }).locator('.cards'))
      await desk.getByText(text).waitFor()
    }
    assert.equal(await stageOf(), 'sewing')
    await spot('В пошиве').locator('.bc-title').dragTo(desk.getByRole('region', { name: 'Вносим правки' }).locator('.cards'))
    await spot('Вносим правки').waitFor()
    assert.equal(await stageOf(), 'fixes')
    // Назад правила не пускают: перетаскивание возвращает последний перевод.
    await spot('Вносим правки').locator('.bc-title').dragTo(desk.getByRole('region', { name: 'В пошиве' }).locator('.cards'))
    await spot('В пошиве').waitFor()
    assert.deepEqual((await byId(admin, id)).history.map(h => [h.to_stage, h.revert]),
      [['sewing', false], ['finishing', false], ['sewing', true], ['fixes', false], ['finishing', false], ['fixes', true], ['sewing', true],
        ['fixes', false], ['sewing', true]])
    // Карточка открывается поверх доски, Escape закрывает её и возвращает фокус. Набранное без вопроса не теряется.
    await spot('В пошиве').getByRole('link', { name: 'Доска ' + tag }).press('Enter')
    const sheet = desk.getByRole('dialog', { name: 'Доска ' + tag })
    await sheet.waitFor()
    assert.equal(desk.url(), base + '/orders/' + id)
    assert(await desk.locator('.board').isVisible() && await desk.locator('.adm-body').evaluate(node => node.inert))
    // Закрашенная кнопка на карточке одна.
    assert.deepEqual(await sheet.locator('.btn:not(.ghost)').allTextContents(), ['Назначить примерку'])
    await sheet.getByRole('button', { name: 'Назначить примерку' }).click()
    await sheet.getByLabel('Время следующей примерки').fill('2031-06-01T12:00')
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
  await guest.getByText('У меня нет Telegram').click()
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
  const [created, key] = await apply({ garment: direct, email: directMail })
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
  assert.equal((await apply({ garment: direct + ' ловушка', website: 'https://spam.test' }, [], false))[0], 302)
  assert.equal((await apply({ garment: direct + ' быстро' }, [], false))[0], 302)

  const requestsOf = async () => (await (await admin.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props.requests
  let requests = await requestsOf()
  const sent = requests.find(r => r.id === requestId)
  assert.deepEqual([sent.garment, sent.service, sent.status, sent.heard_from, sent.desired_date.slice(0, 10), sent.utm],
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
  assert.deepEqual([sent.no_telegram, directRequest.no_telegram], [true, false])

  // #61: заявка сразу видна в кабинете, вход — по почте из неё. Только своя и без контактов, пожеланий, файлов и цены.
  const vera = await fresh()
  await signIn(vera, veraMail)
  await vera.getByRole('heading', { name: wanted }).waitFor()
  await vera.getByText('Заявка на рассмотрении', { exact: true }).waitFor()
  assert.equal(await vera.getByRole('link', { name: wanted }).count(), 0)
  assert(await vera.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const waiting = await cabinet(vera)
  assert.deepEqual([waiting.orders, waiting.requests], [[], [{ id: requestId, garment: wanted, service: 'custom', closed: false,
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
  assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'new', to: 'closed' }), 302)
  assert.equal(await post(admin, `/requests/${directRequest.id}/status`, { from: 'new', to: 'closed' }), 302)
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
  // Закрыть и вернуть заявку можно, не открывая её.
  const directCard = admin.locator(`[data-card=request${directRequest.id}]`)
  await directCard.getByRole('button', { name: 'Новая заявка' }).click()
  await admin.getByRole('menuitem', { name: 'Закрыть без заказа' }).click()
  await directCard.waitFor({ state: 'detached' })
  assert.equal(admin.url(), base + '/orders')
  await admin.getByRole('button', { name: /^Закрытые заявки/ }).click()
  await directCard.getByRole('button', { name: 'Закрытая заявка' }).click()
  await admin.getByRole('menuitem', { name: 'Вернуть в новые' }).click()
  await directCard.getByRole('button', { name: 'Новая заявка' }).waitFor()
  await admin.locator(`[data-card=request${requestId}]`).getByRole('link', { name: wanted }).click()
  const requestCard = admin.locator('.acard')
  await requestCard.getByRole('heading', { name: wanted }).waitFor()
  assert.equal(admin.url(), base + '/requests/' + requestId)
  await requestCard.getByRole('button', { name: 'Открыть эскиз.png' }).click()
  await admin.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
  assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await requestCard.getByRole('link', { name: 'Создать заказ' }).click()
  assert.deepEqual([await admin.getByLabel('Изделие').inputValue(), await admin.getByLabel('Дата выдачи').inputValue()],
    [wanted, '2031-06-01'])
  await admin.getByLabel('Стоимость').fill('5000')
  await admin.locator('form.create').getByRole('button', { name: 'Создать заказ' }).click()
  await requestCard.locator('select.stage').waitFor()
  requests = await requestsOf()
  assert(!requests.some(r => r.id === requestId))
  const made = (await queue(master)).find(o => o.garment === wanted)
  assert.equal(admin.url(), base + '/orders/' + made.id)
  // Принятая заявка ведёт в свой заказ, второй раз её не принять.
  for (const url of ['/requests/' + requestId, '/orders/new?request=' + requestId]) {
    await admin.goto(base + url)
    assert.equal(admin.url(), base + '/orders/' + made.id)
  }
  assert.deepEqual([made.attachments.length, made.reference, made.service], [2, 'https://example.test/look', 'custom'])
  assert.equal((await byId(admin, made.id)).email, veraMail)
  assert.equal((await master.request.get(base + made.attachments[0].url.slice('/atelier'.length))).status(), 200)
  // В кабинете на месте заявки теперь заказ.
  const settled = await cabinet(vera)
  assert.deepEqual([settled.orders.map(o => o.id), settled.requests], [[made.id], []])
  await vera.reload()
  await vera.getByRole('link', { name: wanted }).waitFor()
  assert.equal(await vera.getByText('Заявка на рассмотрении').count(), 0)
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
  assert.equal(await post(admin, '/orders', { customer: 'Т', phone: '+70000000000', garment: 'Дубль', service: 'repair',
    due: '2031-06-01', price: '1', deposit: '0', request_id: requestId }), 422)
  await guest.close()
  const orders = await queue(master)
  assert(orders.some(o => o.id === initial.id))
  for (const order of orders) {
    assert.deepEqual(Object.keys(order).sort(),
      ['attachments','attention','can_meet','cancelled','customer','due','frozen','garment','handover','history','id','meetings','moves',
        'notes','phone','reference','service','stage','undo'])
  }
  const html = await (await master.request.get(base + '/orders')).text()
  assert(!/price|deposit|payments|balance|shipment|1300051|0000-0000-42/.test(html))
  for (const action of ['invoices', 'invoices/1/revoke', 'price', 'cancel', 'restore', 'refunds', 'refunds/1/retry', 'receipts/1/retry', 'receipts/1/manual']) {
    assert.equal(await post(master, '/orders/' + initial.id + '/' + action, { kind: 'full', work: 1, delivery: '0' }), 403)
  }
  assert.equal(await post(master, '/orders', { role: 'admin' }), 403)
  assert.equal((await find()).history.length, 9)
  assert.equal((await master.request.post(base + '/orders')).status(), 419)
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

  // Письмо о заявке — без имени и изделия.
  await notify(later())
  const formMail = mails(veraMail).map(qp).find(text => text.includes('Мы получили вашу заявку № ' + requestId + '.'))
  assert(formMail && !formMail.includes('Вера') && !formMail.includes(wanted) && formMail.includes('http://127.0.0.1:8123/atelier/kabinet'))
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
  assert.equal(await post(admin, '/orders/' + ownOrder.id + '/meetings', { starts_at: '2031-06-10T12:00' }), 302)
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
  const view = mineProps.orders[0]
  assert.deepEqual(Object.keys(view).sort(), ['balance', 'cancelled', 'delivery', 'deposit', 'due', 'garment', 'handover_method',
    'id', 'invoice', 'meetings', 'paid', 'payments', 'photo', 'price', 'refunds', 'service', 'split', 'status', 'terms', 'terms_at'])
  assert.deepEqual([view.status, view.price, view.deposit, view.paid, view.balance, view.payments.length, view.invoice, view.terms_at],
    ['work', 2000000, 1000000, 0, 2000000, 0, null, null])
  assert.deepEqual(view.meetings.map(m => [m.status, m.n, m.actions]), [['proposed', 1, ['confirm', 'request']]])
  // Заказ открывается по своему адресу, чужой — 404.
  await client.getByRole('link', { name: own }).click()
  await client.waitForURL(base + '/kabinet/orders/' + ownOrder.id)
  await client.getByText('Первая примерка — ателье предлагает время').waitFor()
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
    const offer = (await billing(id)).offer
    assert.deepEqual(offer, { kind: 'stage1', work: 1000000 })
    assert.equal(await post(admin, '/orders/' + id + '/invoices', { kind: 'stage1', work: 999999, delivery: '0' }), 422)
    assert.equal(await post(admin, '/orders/' + id + '/invoices', { kind: 'stage2', work: 1000000, delivery: '0' }), 422)
    assert.equal(await bill(id), 302)
    assert.equal(await post(admin, '/orders/' + id + '/invoices', { ...offer, delivery: '0' }), 302)
    const first = (await billing(id)).invoice
    assert.equal(await post(admin, '/orders/' + id + '/price', { price: '30000', deposit: '15000' }), 422)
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
    assert.deepEqual([after.paid, after.balance, after.payments.length, after.invoice], [1000000, 1000000, 1, null])
    assert.equal(await post(client, payPath, { invoice: first.id }), 422)

    // Цена выросла: первый этап прежний, условия нужно подтвердить заново.
    assert.equal(await post(admin, '/orders/' + id + '/price', { price: '22000', deposit: '11000' }), 422)
    assert.equal(await post(admin, '/orders/' + id + '/price', { price: '22000', deposit: '10000' }), 302)
    assert.equal((await billing(id)).terms_at, null)
    assert.equal(await bill(id), 302)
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
    assert.deepEqual([(await mineOrder()).paid, (await mineOrder()).balance], [2200000, 0])
    await client.goto(base + '/kabinet/orders/' + id)

    // Отмена: счёт отозван, работа закрыта, вещь отдают без оплаты, ошибочную отмену можно вернуть.
    const dropped = await crmless('Отмена')
    assert.equal(await bill(dropped), 302)
    const open11 = (await billing(dropped)).invoice.id
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: '' }), 422)
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: 'Отказ от ремонта' }), 302)
    assert.equal(await post(payer, '/kabinet/orders/' + dropped + '/pay', { invoice: open11 }), 422)
    let gone = await byId(admin, dropped)
    assert.deepEqual([gone.cancelled, gone.moves, gone.billing.invoice, gone.billing.offer, gone.billing.cancel.reason, gone.handover.marks],
      [true, [], null, null, 'Отказ от ремонта', ['issue', 'receive']])
    assert.equal((await cabinet(payer)).orders.find(o => o.id === dropped).status, 'cancelled')
    assert.equal(await post(admin, '/orders/' + dropped + '/restore', {}), 302)
    assert.deepEqual((await byId(admin, dropped)).handover.marks, ['receive'])
    assert.equal(await post(admin, '/orders/' + dropped + '/cancel', { reason: 'Отказ от ремонта' }), 302)
    assert.equal(await post(master, '/orders/' + dropped + '/handover', { mark: 'issue' }), 302)
    assert.equal(await post(admin, '/orders/' + dropped + '/restore', {}), 422)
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
    customer: 'Клиент Вошедший', phone: '+70000000012', email, garment: 'Прошлый заказ ' + tag, service: 'repair', due: '2031-07-01', price: '1000', deposit: '0', no_telegram }), 302)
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
  // Имя и телефон из прошлых заявок не подставляются, согласие не отмечено.
  assert.deepEqual([await inside.getByLabel('Имя и фамилия').inputValue(), await inside.getByLabel('Телефон').inputValue(), await inside.getByLabel(/Даю согласие/).isChecked()], ['', '', false])
  assert(!/Клиент Вошедший|000-00-12|\+7000/.test(await (await inside.request.get(base + '/zayavka')).text()))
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
    delete crm.statuses['atelier-fixes']
    crm.scopes.pop()
    const [checkCode, checkText] = await artisan('atelier:crm-check')
    assert.equal(checkCode, 1)
    assert.match(checkText, /нет права reference_read[^]*статус atelier-fixes/)
    crm.scopes.push('reference_read')
    crm.statuses['atelier-fixes'] = { code: 'atelier-fixes', active: true }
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
    assert.equal(await move(sentOrder, 'sewing', 'finishing'), 302)
    assert.equal(await move(sentOrder, 'finishing', 'ready'), 302)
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
    assert.deepEqual(remote.statuses, ['sewing', 'finishing', 'ready', 'issued', 'ready'].map(x => 'atelier-' + x))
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
      await sync() // Срок следующей попытки ещё не наступил.
      assert.equal(crm.log.length, quiet)
      assert.equal(await post(admin, '/orders/' + lost.id + '/crm/retry', {}), 302)
    }
    await sync()
    assert.equal(inCrm(lost).length, 1)
    assert.deepEqual(paid(lost), [100])
    assert.equal(crm.customers.filter(c => c.phones.some(p => p.number === crmPhone(2))).length, 1)
    assert.equal((await crmState(lost)).state, 'sent')

    // Статуса нет в справочнике CRM: ошибка видна, следующие стадии ждут, платёж уходит. После «Повторить» порядок сохранён.
    delete crm.statuses['atelier-fixes']
    assert.equal(await move(lost, 'sewing', 'fixes'), 302)
    assert.equal(await move(lost, 'fixes', 'finishing'), 302)
    assert.equal(await move(lost, 'finishing', 'ready'), 302)
    await settle(lost.id)
    await sync()
    assert.equal((await crmState(lost)).state, 'failed')
    assert.match((await crmState(lost)).error, /400.*status: Status does not exist/)
    assert.deepEqual(inCrm(lost)[0].statuses, ['atelier-sewing'])
    assert.deepEqual(paid(lost), [100, 12900.51])
    crm.statuses['atelier-fixes'] = { code: 'atelier-fixes', active: true }
    await open(admin, lost.garment)
    await admin.locator('.acard .crm').getByRole('button', { name: 'Повторить' }).click()
    await until(async () => (await crmState(lost)).state === 'retry')
    await sync()
    assert.deepEqual(inCrm(lost)[0].statuses, ['sewing', 'fixes', 'finishing', 'ready'].map(x => 'atelier-' + x))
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
    assert.equal(await move(offline, 'sewing', 'ready'), 302)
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
      assert.equal(await post(admin, '/orders/' + order.id + '/restore', {}), 422)
      for (let i = 0; i < 2; i++) await cron()
      assert.deepEqual(kassa.refunds.map(r => r.amount.value), ['17500.00', '12000.00'])
      const returned = await billing(order.id)
      assert.deepEqual([returned.refunds[0].state, returned.refunds[0].amount, returned.refunds[0].withheld, returned.refundable, returned.can_restore],
        ['done', 2950000, 500000, 500000, false])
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
      for (const action of ['cancel', 'restore']) assert.equal(await post(admin, '/orders/' + mistake.id + '/' + action, { reason: 'Ошибка' }), 302)
      await sync()
      assert.deepEqual(inCrm(mistake)[0].statuses, ['atelier-sewing', 'cancel-other', 'atelier-sewing'])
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
    const stage = (order, from, to) => post(admin, '/orders/' + order.id + '/stage', { from, to })
    const undo = async order => post(admin, '/orders/' + order.id + '/stage/undo', { change: (await byId(admin, order.id)).undo.id })
    const journal = async order => (await byId(admin, order.id)).notices.map(n => [n.title, n.state])
    // Письма прошлых шагов уходят первыми и дальше не мешают.
    await notify(later())

    const order = await place('status')
    await notify()
    assert.deepEqual(subjects(order.email), ['Заказ № ' + order.id + ' оформлен'])
    assert(qp(mails(order.email)[0]).includes('пн–пт с 10:00 до 19:00, по предварительной записи. Записаться: +7 916 793-52-08.'))
    assert(qp(mails(order.email)[0]).includes('http://127.0.0.1:8123/atelier/kabinet'))
    // Готовность отметили и сразу вернули: письма нет. Внутренние стадии клиентке не сообщаются.
    assert.equal(await stage(order, 'sewing', 'ready'), 302)
    await notify()
    assert.equal(await undo(order), 302)
    assert.equal(await stage(order, 'sewing', 'fixes'), 302)
    await notify(later())
    assert.equal(await stage(order, 'fixes', 'finishing'), 302)
    await notify(later())
    assert.equal(mails(order.email).length, 1)
    // Готово → правки → готово внутри паузы: одно письмо.
    for (const [from, to] of [['finishing', 'ready'], ['ready', 'fixes'], ['fixes', 'ready']]) assert.equal(await stage(order, from, to), 302)
    await notify(later())
    await notify(later())
    const about = 'Заказ № ' + order.id
    assert.deepEqual(subjects(order.email).slice(1), [about + ' готов'])
    // Тот же статус после возврата внутри паузы повторно не приходит.
    assert.equal(await stage(order, 'ready', 'fixes'), 302)
    assert.equal(await stage(order, 'fixes', 'ready'), 302)
    await notify(later())
    assert.equal(mails(order.email).length, 2)
    // Клиентке сказали «готово», а заказ вернулся в работу: письмо о доработке, затем снова о готовности.
    assert.equal(await stage(order, 'ready', 'fixes'), 302)
    await notify(later())
    assert.equal(await stage(order, 'fixes', 'finishing'), 302)
    await notify(later())
    assert.equal(await stage(order, 'finishing', 'ready'), 302)
    await notify(later())
    assert.deepEqual(subjects(order.email).slice(2), [about + ': нужна доработка', about + ' готов'])
    // Доставка: письмо при передаче, о «Доставлено» не пишем.
    assert.equal(await post(admin, '/orders/' + order.id + '/handover/method', { method: 'delivery' }), 302)
    await settle(order.id)
    for (const mark of ['send', 'deliver']) {
      assert.equal(await post(admin, '/orders/' + order.id + '/handover', { mark }), 302)
      await notify(later())
    }
    assert.deepEqual(subjects(order.email).slice(4), [about + ' передан в доставку'])

    // Счёт: письмо через паузу. Отозванный и уже оплаченный счёт письма не дают.
    const billed = await place('invoice')
    assert.equal(await stage(billed, 'sewing', 'ready'), 302)
    await notify(later())
    const letters = mails(billed.email).length
    const billPath = '/orders/' + billed.id + '/invoices'
    assert.equal(await bill(billed.id), 302)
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

    // Возврат: письмо, когда вернулись все части, с удержанием и расчётом. О повторном — «ещё» и общая сумма.
    const refunded = await place('refund', { service: 'pattern', price: '300', deposit: '200' })
    await settle(refunded.id)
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
    const ready = async id => {
      const { service } = await byId(admin, id)
      for (const [from, to] of service === 'repair' ? [['sewing', 'ready']] : [['sewing', 'finishing'], ['finishing', 'ready']]) {
        assert.equal(await post(admin, '/orders/' + id + '/stage', { from, to }), 302)
      }
    }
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
  console.log(process.env.ATELIER_PART ? 'OK: часть ' + process.env.ATELIER_PART : 'OK: health check, admin create, service, stage transitions, repair skips, undo, master stage moves, history, stages of payment, invoices, delivery, terms, YooKassa payment, left and expired payment, lost reply, repeated and forged notifications, missed notification, no handover before payment, cancel and restore, refunds with withholding, lost and rejected refunds, refunds and totals in RetailCRM, validation, fittings with reschedule, outcome, no-show, pickup, delivery, inbound repair, freeze, master mobile queue, HTML/JSON, 403, CSRF, staff invite, role, block, password link, sessions, logout replay, request form with files, UTM, consents, duplicates, spam, file rights, order from request, client cabinet by email code, own orders only, confirm and reschedule, attempts, resend, email change, Russian date field, request form for a signed-in client, expired session, RetailCRM order, statuses in order, separate payments, no duplicates after lost replies, manual retry, customer match and choice, notices once per public change, invoice notice, reminder, team, mail failure and retry, receipts off by default, receipt settings, prepayment, closing, withheld and refund receipts, lost, rejected, stuck and manual receipts, demo DB unchanged')
} finally {
  await browser?.close()
  server.kill()
  receiptServer?.kill()
  crm.close()
  kassa.close()
}
