// Дымовая проверка закрытого стенда в браузере: Basic Auth, вход обеих ролей, заказ и платёж,
// выдача мастеру без финансов, раздел «Сотрудники» только у администратора, cookie, выход. Создаёт один синтетический заказ.
//   STAND_URL=https://… STAND_BASIC=user:pass STAND_ADMIN=email:pass STAND_MASTER=email:pass node tests/stand.mjs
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
const [username, password] = pair('STAND_BASIC')
const accounts = { admin: pair('STAND_ADMIN'), master: pair('STAND_MASTER') }

const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {})
try {
  const anonymous = await browser.newContext()
  assert.equal((await anonymous.request.get(base + '/login')).status(), 401)
  await anonymous.close()

  const login = async role => {
    const context = await browser.newContext({ httpCredentials: { username, password }, viewport: { width: 360, height: 800 } })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => { throw error })
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort())
    await page.goto(base + '/')
    assert.equal(page.url(), base + '/login')
    await page.getByText('Закрытый стенд · Только тестовые данные').waitFor()
    await page.getByLabel('Почта').fill(accounts[role][0])
    await page.getByLabel('Пароль').fill(accounts[role][1])
    await page.getByText('Войти').click()
    await page.getByRole('heading', { name: 'Очередь' }).waitFor()
    const cookies = await context.cookies()
    for (const name of ['vovsuda_atelier_staging', 'vovsuda_atelier_xsrf_staging']) {
      const cookie = cookies.find(c => c.name === name)
      assert(cookie && cookie.path === '/atelier' && cookie.secure && cookie.sameSite === 'Strict', name)
    }
    assert(!cookies.some(c => c.name === 'XSRF-TOKEN' || c.path === '/'))
    return page
  }
  const queue = async page => (await (await page.request.get(base, { headers: { 'X-Inertia': 'true' } })).json()).props.orders

  const admin = await login('admin')
  const mark = randomUUID().slice(0, 8)
  const garment = 'Стендовое пальто ' + mark
  await admin.getByText('+ Новый заказ').click()
  for (const [field, value] of Object.entries({
    'Имя и фамилия': 'Тест Стендова', 'Телефон': '+70000000000', 'Изделие': garment,
    'Дата выдачи': '2031-05-14', 'Стоимость': '13000', 'Плановая предоплата': '2000',
  })) await admin.getByLabel(field).fill(value)
  await admin.getByLabel('Вид услуги').selectOption('pattern')
  await admin.getByText('Создать заказ').click()
  await admin.getByText(garment).click()
  const card = admin.locator('details[open]')
  await card.getByLabel('Получено').fill('2000')
  await card.getByText('Записать платёж').click()
  await admin.waitForFunction(() => document.querySelector('details[open] input[inputmode=decimal]')?.value === '')
  const order = (await queue(admin)).find(o => o.garment === garment)
  assert.deepEqual([order.balance, order.payments.length], [1100000, 1])

  const master = await login('master')
  await master.getByText(garment, { exact: true }).click()
  const html = await (await master.request.get(base)).text()
  assert(html.includes(mark) && !/price|deposit|payments|balance/.test(html))
  assert.equal((await master.request.post(base + '/orders/' + order.id + '/payments', {
    data: { uuid: randomUUID(), amount: '1' }, maxRedirects: 0, headers: { Accept: 'application/json' },
  })).status(), 419)

  // Сотрудники: раздел есть у администратора, мастеру закрыт и в интерфейсе, и при прямом запросе.
  await admin.getByRole('link', { name: 'Сотрудники' }).click()
  await admin.getByRole('heading', { name: 'Сотрудники' }).waitFor()
  assert.equal(await master.getByRole('link', { name: 'Сотрудники' }).count(), 0)
  assert.equal((await master.request.get(base + '/staff')).status(), 403)

  await master.getByText('Выйти').click()
  await master.waitForURL(base + '/login')
  assert.equal((await master.request.get(base + '/', { maxRedirects: 0 })).status(), 302)
  console.log('OK stand: basic auth, admin and master login, order and payment, master without finance, staff section admin only, cookies, logout:', garment)
} catch (error) {
  for (const [i, page] of browser.contexts().flatMap(c => c.pages()).entries()) {
    await page.screenshot({ path: `stand-failure-${i}.png` }).catch(() => {})
  }
  throw error
} finally {
  await browser.close()
}
