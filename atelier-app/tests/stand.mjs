// Дымовая проверка закрытого стенда в браузере: Basic Auth, если включён, вход обеих ролей, новый заказ через согласование
// и счёт (без оплаты), выдача мастеру без финансов, сообщение мастера с фото в «Заметках и фото», раздел «Сотрудники» только у администратора, главная и заявка с формы с файлом,
// страница входа в кабинет клиентки (без отправки письма), cookie, выход.
// Создаёт один синтетический заказ и одну заявку.
//   STAND_URL=https://… [STAND_BASIC=user:pass] STAND_ADMIN=email:pass STAND_MASTER=email:pass node tests/stand.mjs
import { chromium } from 'playwright'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const pair = name => {
  const value = process.env[name] ?? ''
  const at = value.indexOf(':')
  assert(at > 0, name + ' ожидается в виде login:password')
  return [value.slice(0, at), value.slice(at + 1)]
}
const origin = new URL(process.env.STAND_URL ?? '').origin
const base = origin + '/atelier'
const [username, password] = process.env.STAND_BASIC ? pair('STAND_BASIC') : []
const httpCredentials = username ? { username, password } : undefined
const accounts = { admin: pair('STAND_ADMIN'), master: pair('STAND_MASTER') }

const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {})
try {
  const anonymous = await browser.newContext()
  assert.equal((await anonymous.request.get(base + '/login')).status(), username ? 401 : 200)
  await anonymous.close()

  const login = async role => {
    const context = await browser.newContext({ httpCredentials, viewport: { width: 360, height: 800 } })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => { throw error })
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    await page.goto(base + '/orders')
    assert.equal(page.url(), base + '/login')
    await page.getByText('Закрытый стенд · Только вымышленные данные').waitFor()
    await page.getByLabel('Почта').fill(accounts[role][0])
    await page.getByLabel('Пароль').fill(accounts[role][1])
    await page.getByText('Войти').click()
    await page.getByRole('heading', { name: 'Заказы' }).waitFor()
    const cookies = await context.cookies()
    for (const name of ['vovsuda_atelier_staging', 'vovsuda_atelier_xsrf_staging']) {
      const cookie = cookies.find(c => c.name === name)
      assert(cookie && cookie.path === '/atelier' && cookie.secure && cookie.sameSite === 'Strict', name)
    }
    assert(!cookies.some(c => c.name === 'XSRF-TOKEN' || c.path === '/'))
    return page
  }
  const queue = async page => (await (await page.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props.orders

  const admin = await login('admin')
  const mark = randomUUID().slice(0, 8)
  const garment = 'Стендовое пальто ' + mark
  await admin.getByRole('link', { name: 'Новый заказ' }).click()
  const card = admin.locator('.acard')
  // Поля сохраняются сами: заказ появляется с первым из них, остальные дописываются в него же.
  for (const [field, value] of Object.entries({
    'Изделие': garment, 'Срок': '14.05.2031', 'Имя и фамилия': 'Тест Стендова', 'Телефон': '+70000000000',
    'Почта': 'stand-check@example.test', 'Стоимость': '13000', 'Первый этап': '2000',
  })) await card.getByRole('textbox', { name: field }).fill(value)
  await card.getByLabel('Услуга').selectOption('pattern')
  await card.getByRole('button', { name: 'Согласовано, передать в работу' }).click()
  // Счёт на первый этап уходит сам.
  await card.getByText('Ждём оплату: этап 1').waitFor()
  const orders = (await queue(admin)).filter(o => o.garment === garment)
  assert.equal(orders.length, 1)
  const [order] = orders
  assert.equal(admin.url(), base + '/orders/' + order.id)
  assert.deepEqual([order.stage, order.billing.balance, order.billing.invoice.kind, order.billing.invoice.amount], ['prepay', 1300000, 'stage1', 200000])

  // Заявка с формы гостем: файл, подтверждение, заявка и вложение у администратора.
  const guestContext = await browser.newContext({ httpCredentials, viewport: { width: 360, height: 800 } })
  const guest = await guestContext.newPage()
  guest.setDefaultTimeout(15000)
  await guest.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
  await guest.goto(base + '/?utm_source=stand-check')
  await guest.getByRole('link', { name: 'Оставить заявку' }).first().click()
  await guest.waitForURL(base + '/zayavka?utm_source=stand-check')
  const wanted = 'Стендовая заявка ' + mark
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
  await guest.getByRole('radio', { name: /Ремонт и подгонка/ }).check()
  await guest.getByLabel('Вещь').fill(wanted)
  await guest.getByLabel('Имя и фамилия').fill('Тест Стендова')
  await guest.getByLabel('Телефон').fill('+70000000000')
  await guest.getByLabel('Почта').fill('stand-check@example.test')
  await guest.getByLabel('Фото или эскизы').setInputFiles([{ name: 'эскиз.png', mimeType: 'image/png', buffer: png }])
  await guest.getByText('Даю согласие на обработку').click()
  assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.waitForTimeout(3500)
  await guest.getByRole('button', { name: 'Отправить заявку' }).click()
  await guest.getByRole('heading', { name: /Заявка № \d+ принята/ }).waitFor()
  // Кабинет клиентки: без входа — страница входа; почта без заказа получает тот же ответ, письмо не уходит.
  await guest.goto(base + '/kabinet')
  assert.equal(guest.url(), base + '/kabinet/vhod')
  await guest.getByLabel('Почта').fill('nobody-' + mark + '@example.test')
  await guest.getByRole('button', { name: 'Получить код' }).click()
  await guest.getByLabel('Код из письма').waitFor()
  assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guestContext.close()
  const sent = (await (await admin.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props.requests
    .find(r => r.garment === wanted)
  assert.deepEqual([sent.status, sent.utm, sent.files.length], ['new', { source: 'stand-check' }, 1])
  const file = await admin.request.get(origin + sent.files[0].url)
  assert.deepEqual([file.status(), file.headers()['content-type']], [200, 'image/png'])
  assert.deepEqual(await file.body(), png)

  const master = await login('master')
  await master.goto(base + '/orders/' + order.id)
  await master.locator('.acard').getByText(garment).waitFor()
  const html = await (await master.request.get(base + '/orders')).text()
  assert(html.includes(mark) && !/price|deposit|payments|balance|admin_notes/.test(html))
  assert.equal((await master.request.post(base + '/orders/' + order.id + '/invoices', {
    data: { kind: 'stage1', work: 1, delivery: '0' }, maxRedirects: 0, headers: { Accept: 'application/json' },
  })).status(), 419)

  // «Заметки и фото»: мастер пишет и прикладывает фото, администратор видит и то, и другое.
  const feed = page => page.locator('.acard').getByRole('region', { name: 'Заметки и фото' })
  const said = 'Стендовая заметка ' + mark
  await feed(master).locator('textarea').fill(said)
  await feed(master).getByLabel('Фото к сообщению').setInputFiles([{ name: 'ткань.png', mimeType: 'image/png', buffer: png }])
  await feed(master).getByRole('button', { name: 'Отправить' }).click()
  await feed(master).getByRole('listitem').getByText(said).waitFor()
  await admin.reload()
  await feed(admin).getByRole('listitem').getByText(said).waitFor()
  await feed(admin).getByRole('button', { name: 'Открыть ткань.png' }).waitFor()
  const { messages } = await (await admin.request.get(base + '/orders/' + order.id + '/messages')).json()
  assert.deepEqual(messages.map(m => [m.text, m.files.map(f => f.name)]), [[said, ['ткань.png']]])
  const shot = await admin.request.get(origin + messages[0].files[0].url)
  assert.deepEqual([shot.status(), shot.headers()['content-type']], [200, 'image/png'])
  assert.deepEqual(await shot.body(), png)

  // Сотрудники: раздел есть у администратора, мастеру закрыт и в интерфейсе, и при прямом запросе.
  await admin.getByRole('link', { name: 'Сотрудники' }).click()
  await admin.getByRole('heading', { name: 'Сотрудники' }).waitFor()
  assert.equal(await master.getByRole('link', { name: 'Сотрудники' }).count(), 0)
  assert.equal((await master.request.get(base + '/staff')).status(), 403)
  assert.equal((await master.request.get(origin + sent.files[0].url)).status(), 403)
  assert(!('requests' in (await (await master.request.get(base + '/orders', { headers: { 'X-Inertia': 'true' } })).json()).props))

  await master.getByText('Выйти').click()
  await master.waitForURL(base + '/login')
  assert.equal((await master.request.get(base + '/orders', { maxRedirects: 0 })).status(), 302)
  console.log('OK stand: access, admin and master login, order through negotiation and invoice, master without finance, order note with photo, staff section admin only, request form with file, client cabinet login page, cookies, logout:', garment)
} catch (error) {
  for (const [i, page] of browser.contexts().flatMap(c => c.pages()).entries()) {
    await page.screenshot({ path: `stand-failure-${i}.png` }).catch(() => {})
  }
  throw error
} finally {
  await browser.close()
}
