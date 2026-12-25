import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

// Имитация API ЮKassa v3 для теста: создание и чтение платежа, страница оплаты.
// Написана по https://yookassa.ru/developers/using-api/interaction-format. Настоящую ЮKassa она не заменяет.
export async function startKassa() {
  // fault: 'down' — отказ до обработки, 'lost' — платёж создан, но ответ потерян.
  // refund: чем ЮKassa ответит на возврат — succeeded, pending, canceled или 'reject' (отказ создать).
  // receipt: чем закончится регистрация чека — succeeded, pending, canceled или 'reject' (отказ создать закрывающий).
  const kassa = { payments: [], refunds: [], receipts: [], keys: new Map(), sent: new Map(), log: [], bodies: [], fault: null, refund: 'succeeded',
    receipt: 'succeeded' }
  const fail = (code, name) => [code, { type: 'error', id: randomUUID(), code: name, description: name }]

  const kopecks = amount => Math.round(Number(amount.value) * 100)
  /** Состав чека: почта, услуги по одной и сумма, равная сумме операции. */
  const wrongReceipt = (receipt, amount, modes) => !receipt.customer?.email || !receipt.items?.length
    || receipt.items.some(i => !i.description || i.description.length > 128 || i.quantity !== 1 || !(kopecks(i.amount) > 0)
      || !Number.isInteger(i.vat_code) || i.payment_subject !== 'service' || !modes.includes(i.payment_mode))
    || receipt.items.reduce((sum, i) => sum + kopecks(i.amount), 0) !== kopecks(amount)
  const addReceipt = (fields, { items, settlements }) => {
    const receipt = { id: 'rt-' + randomUUID(), status: kassa.receipt, ...fields, items, settlements }
    kassa.receipts.push(receipt)
    return receipt
  }

  /**
   * Итог на стороне ЮKassa: succeeded или canceled. Отказ карты платёж не закрывает: он остаётся pending,
   * клиентка пробует другую карту на той же странице, а canceled приходит по истечении срока.
   */
  kassa.finish = (payment, status = 'succeeded') => {
    Object.assign(payment, status === 'succeeded'
      ? { status, paid: true, captured_at: new Date().toISOString() }
      : { status, cancellation_details: { party: 'yoo_money', reason: 'expired_on_confirmation' } })
    delete payment.confirmation
    const { receipt } = kassa.bodies.find(b => b.metadata?.attempt === payment.metadata.attempt)
    if (status === 'succeeded' && receipt) {
      payment.receipt_registration = addReceipt({ type: 'payment', payment_id: payment.id }, receipt).status
    }
  }

  function handle(method, path, headers, body, query) {
    if (headers.authorization !== 'Basic ' + Buffer.from('100500:test_key').toString('base64')) return fail(401, 'invalid_credentials')
    let match
    if (method === 'GET' && path === '/v3/receipts') {
      return [200, { type: 'list', items: kassa.receipts.filter(r => r.payment_id === query.get('payment_id')) }]
    }
    if (method === 'GET' && (match = path.match(/^\/v3\/receipts\/([^/]+)$/))) {
      const receipt = kassa.receipts.find(r => r.id === match[1])
      return receipt ? [200, receipt] : fail(404, 'not_found')
    }
    if (method === 'POST' && path === '/v3/receipts') {
      const key = headers['idempotence-key'], data = JSON.parse(body)
      if (kassa.keys.has(key)) return [200, kassa.keys.get(key)]
      const [settlement] = data.settlements
      if (kassa.receipt === 'reject' || data.type !== 'payment' || data.send !== true || settlement.type !== 'prepayment'
        || kassa.payments.find(p => p.id === data.payment_id)?.status !== 'succeeded'
        || wrongReceipt(data, settlement.amount, ['full_payment'])) return fail(400, 'invalid_request')
      const receipt = addReceipt({ type: 'payment', payment_id: data.payment_id }, data)
      kassa.keys.set(key, receipt)
      return [200, receipt]
    }
    if (method === 'GET' && path === '/v3/refunds') {
      return [200, { type: 'list', items: kassa.refunds.filter(r => r.payment_id === query.get('payment_id')) }]
    }
    if (method === 'GET' && (match = path.match(/^\/v3\/refunds\/([^/]+)$/))) {
      const refund = kassa.refunds.find(r => r.id === match[1])
      return refund ? [200, refund] : fail(404, 'not_found')
    }
    if (method === 'POST' && path === '/v3/refunds') {
      const key = headers['idempotence-key'], data = JSON.parse(body)
      if (kassa.keys.has(key)) return [200, kassa.keys.get(key)]
      const payment = kassa.payments.find(p => p.id === data.payment_id)
      const done = kassa.refunds.filter(r => r.payment_id === data.payment_id && r.status !== 'canceled')
        .reduce((sum, r) => sum + Number(r.amount.value), 0)
      const left = Number(payment?.amount.value) - done - Number(data.amount.value)
      if (kassa.refund === 'reject' || payment?.status !== 'succeeded' || !(Number(data.amount.value) >= 1)
        || (left !== 0 && !(left >= 1))) return fail(400, 'invalid_request')
      // Чек платежа известен: при частичном возврате чек обязателен, при полном ЮKassa возьмёт его из платежа.
      const paid = kassa.bodies.find(b => b.metadata?.attempt === payment.metadata.attempt).receipt
      const whole = data.amount.value === payment.amount.value
      if (data.receipt ? !paid || whole || wrongReceipt(data.receipt, data.amount, ['full_prepayment', 'full_payment']) : paid && !whole) {
        return fail(400, 'invalid_request')
      }
      const refund = { id: randomUUID(), payment_id: data.payment_id, status: kassa.refund, amount: data.amount,
        metadata: data.metadata, created_at: new Date().toISOString(),
        ...(kassa.refund === 'canceled' && { cancellation_details: { party: 'yoo_money', reason: 'insufficient_funds' } }) }
      if (paid && refund.status === 'succeeded') {
        refund.receipt_registration = addReceipt({ type: 'refund', refund_id: refund.id }, data.receipt ?? paid).status
      }
      kassa.refunds.push(refund)
      kassa.keys.set(key, refund)
      return [200, refund]
    }
    if (method === 'GET' && (match = path.match(/^\/v3\/payments\/([^/]+)$/))) {
      const payment = kassa.payments.find(p => p.id === match[1])
      return payment ? [200, payment] : fail(404, 'not_found')
    }
    if (method === 'POST' && path === '/v3/payments') {
      const key = headers['idempotence-key'], data = JSON.parse(body)
      if (!key || key.length > 64) return fail(400, 'invalid_request')
      // Повтор с тем же ключом, но другим содержимым ЮKassa отклоняет.
      if (kassa.keys.has(key)) return kassa.sent.get(key) === body ? [200, kassa.keys.get(key)] : fail(400, 'invalid_request')
      if (!/^\d+\.\d\d$/.test(data.amount.value) || data.amount.currency !== 'RUB' || data.capture !== true
        || data.confirmation.type !== 'redirect' || data.description.length > 128
        || (data.receipt && wrongReceipt(data.receipt, data.amount, ['full_prepayment']))) return fail(400, 'invalid_request')
      const id = randomUUID()
      const payment = { id, status: 'pending', paid: false, amount: data.amount, description: data.description,
        metadata: data.metadata, test: true, created_at: new Date().toISOString(), return_url: data.confirmation.return_url,
        confirmation: { type: 'redirect', confirmation_url: kassa.site + '/page/' + id } }
      kassa.payments.push(payment)
      kassa.sent.set(key, body)
      kassa.keys.set(key, payment)
      return [200, payment]
    }
    return fail(404, 'not_found')
  }

  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const { pathname, searchParams } = new URL(request.url, 'http://kassa')
    const page = pathname.match(/^\/page\/([^/]+?)(\/ok|\/no)?$/)
    if (page) {
      const payment = kassa.payments.find(p => p.id === page[1])
      if (page[2]) {
        kassa.finish(payment, page[2] === '/ok' ? 'succeeded' : 'canceled')
        return response.writeHead(302, { Location: payment.return_url }).end()
      }
      return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(`<h1>Оплата ${payment.amount.value}</h1><a href="${pathname}/ok">Заплатить</a> <a href="${pathname}/no">Срок истёк</a>`)
    }
    // Письмо в почте на другом сайте: одна ссылка.
    if (pathname === '/mail') {
      return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<a href="${searchParams.get('to')}">Ссылка</a>`)
    }
    kassa.log.push(request.method + ' ' + pathname)
    if (request.method === 'POST') kassa.bodies.push(JSON.parse(body))
    const answer = kassa.fault === 'down' ? fail(500, 'internal_server_error')
      : handle(request.method, pathname, request.headers, body, searchParams)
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
