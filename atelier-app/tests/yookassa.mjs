import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

// Имитация API ЮKassa v3 для теста: создание и чтение платежа, страница оплаты.
// Написана по https://yookassa.ru/developers/using-api/interaction-format. Настоящую ЮKassa она не заменяет.
export async function startKassa() {
  // fault: 'down' — отказ до обработки, 'lost' — платёж создан, но ответ потерян.
  const kassa = { payments: [], keys: new Map(), log: [], fault: null }
  const fail = (code, name) => [code, { type: 'error', id: randomUUID(), code: name, description: name }]

  /**
   * Итог на стороне ЮKassa: succeeded или canceled. Отказ карты платёж не закрывает: он остаётся pending,
   * клиентка пробует другую карту на той же странице, а canceled приходит по истечении срока.
   */
  kassa.finish = (payment, status = 'succeeded') => {
    Object.assign(payment, status === 'succeeded'
      ? { status, paid: true, captured_at: new Date().toISOString() }
      : { status, cancellation_details: { party: 'yoo_money', reason: 'expired_on_confirmation' } })
    delete payment.confirmation
  }

  function handle(method, path, headers, body) {
    if (headers.authorization !== 'Basic ' + Buffer.from('100500:test_key').toString('base64')) return fail(401, 'invalid_credentials')
    let match
    if (method === 'GET' && (match = path.match(/^\/v3\/payments\/([^/]+)$/))) {
      const payment = kassa.payments.find(p => p.id === match[1])
      return payment ? [200, payment] : fail(404, 'not_found')
    }
    if (method === 'POST' && path === '/v3/payments') {
      const key = headers['idempotence-key'], data = JSON.parse(body)
      if (!key || key.length > 64) return fail(400, 'invalid_request')
      if (kassa.keys.has(key)) return [200, kassa.keys.get(key)]
      if (!/^\d+\.\d\d$/.test(data.amount.value) || data.amount.currency !== 'RUB' || data.capture !== true
        || data.confirmation.type !== 'redirect' || data.description.length > 128) return fail(400, 'invalid_request')
      const id = randomUUID()
      const payment = { id, status: 'pending', paid: false, amount: data.amount, description: data.description,
        metadata: data.metadata, test: true, created_at: new Date().toISOString(), return_url: data.confirmation.return_url,
        confirmation: { type: 'redirect', confirmation_url: kassa.site + '/page/' + id } }
      kassa.payments.push(payment)
      kassa.keys.set(key, payment)
      return [200, payment]
    }
    return fail(404, 'not_found')
  }

  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const { pathname } = new URL(request.url, 'http://kassa')
    const page = pathname.match(/^\/page\/([^/]+?)(\/ok|\/no)?$/)
    if (page) {
      const payment = kassa.payments.find(p => p.id === page[1])
      if (page[2]) {
        kassa.finish(payment, page[2] === '/ok' ? 'succeeded' : 'canceled')
        return response.writeHead(302, { Location: kassa.back }).end()
      }
      return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(`<h1>Оплата ${payment.amount.value}</h1><a href="${pathname}/ok">Заплатить</a> <a href="${pathname}/no">Срок истёк</a>`)
    }
    kassa.log.push(request.method + ' ' + pathname)
    const answer = kassa.fault === 'down' ? fail(500, 'internal_server_error')
      : handle(request.method, pathname, request.headers, body)
    if (kassa.fault === 'lost') return request.socket.destroy()
    response.writeHead(answer[0], { 'Content-Type': 'application/json' }).end(JSON.stringify(answer[1]))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  kassa.url = 'http://127.0.0.1:' + port
  // Другой сайт, чем 127.0.0.1: браузер не отдаст cookie SameSite=Strict при возврате, как и с настоящей ЮKassa.
  kassa.site = 'http://localhost:' + port
  kassa.close = () => { server.closeAllConnections(); server.close() }
  return kassa
}
