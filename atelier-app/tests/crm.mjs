import { createServer } from 'node:http'

// Имитация RetailCRM API v5 для теста: только методы, которые вызывает приложение, с проверками
// из https://rest-api-docs.retailcrm.ru/v5/. Поведение настоящей CRM она не доказывает.
const STATUSES = ['prepay', 'work', 'fitting', 'ready', 'payment', 'issued', 'sent', 'delivered'].map(s => 'atelier-' + s)
const byCode = codes => Object.fromEntries(codes.map(code => [code, { code, name: code, active: true }]))

export async function startCrm() {
  const crm = {
    customers: [], orders: [], payments: [], log: [], fault: null,
    scopes: ['order_read', 'order_write', 'customer_read', 'customer_write', 'reference_read'],
    statuses: byCode([...STATUSES, 'cancel-other']),
    addCustomer(data) {
      const customer = { id: 1000 + crm.customers.length, site: 'shop', phones: [], ...data }
      crm.customers.push(customer)
      return customer
    },
  }
  const fail = (code, errorMsg, errors) => [code, { success: false, errorMsg, ...(errors && { errors }) }]
  const missing = fail(404, 'Not found')
  const pick = (list, id, query) => list.find(row => query.get('by') === 'id'
    ? row.id === Number(id) : row.externalId === id && row.site === query.get('site'))
  const show = order => ({ ...order, customer: crm.customers.find(c => c.id === order.customer.id),
    payments: Object.fromEntries(crm.payments.filter(p => p.order === order.id).map(p => [p.id, p])) })

  function handle(method, path, query, form) {
    const json = name => JSON.parse(form.get(name))
    let match
    if (path === 'credentials') return [200, { success: true, scopes: crm.scopes, siteAccess: 'access_selective', sitesAvailable: ['atelier', 'shop'] }]
    if ((match = path.match(/^v5\/reference\/(.+)$/))) {
      const key = match[1].replace(/-(\w)/g, (_, c) => c.toUpperCase())
      const list = { sites: byCode(['atelier', 'shop']), orderTypes: byCode(['atelier']), statuses: crm.statuses,
        paymentTypes: byCode(['atelier-cash']), paymentStatuses: byCode(['paid', 'not-paid', 'returned']) }[key]
      return list ? [200, { success: true, [key]: list }] : missing
    }
    if (method === 'GET' && path === 'v5/customers') {
      if (!['20', '50', '100'].includes(query.get('limit'))) return fail(400, 'Errors in the input parameters')
      const sites = [...query].filter(([k]) => k.startsWith('filter[sites]')).map(([, v]) => v)
      const name = query.get('filter[name]'), email = query.get('filter[email]')
      // Поиск нестрогий: по части телефона или почты. Приложение обязано сверить ответ само.
      const customers = crm.customers.filter(c => sites.includes(c.site)
        && (!name || c.phones.some(p => p.number.replace(/\D/g, '').includes(name)))
        && (!email || (c.email ?? '').toLowerCase().includes(email)))
      return [200, { success: true, pagination: {}, customers }]
    }
    if (method === 'POST' && path === 'v5/customers/create') {
      const customer = { site: form.get('site'), ...json('customer') }
      if (crm.customers.some(c => c.externalId === customer.externalId && c.site === customer.site)) return fail(400, 'Customer already exists.')
      return [201, { success: true, id: crm.addCustomer(customer).id }]
    }
    if (method === 'GET' && (match = path.match(/^v5\/customers\/([^/]+)$/))) {
      const customer = pick(crm.customers, match[1], query)
      return customer ? [200, { success: true, customer }] : missing
    }
    if (method === 'POST' && path === 'v5/orders/create') {
      const order = { id: 5000 + crm.orders.length, site: form.get('site'), statuses: [], ...json('order') }
      if (crm.orders.some(o => o.externalId === order.externalId)) return fail(400, 'Order already exists.')
      if (!crm.statuses[order.status]) return fail(400, 'Errors in the entity format', { status: 'Status does not exist.' })
      if (!crm.customers.some(c => c.id === order.customer.id)) return fail(400, 'Customer does not exist.')
      order.statuses.push(order.status)
      crm.orders.push(order)
      return [201, { success: true, id: order.id }]
    }
    if (method === 'POST' && path === 'v5/orders/payments/create') {
      const payment = json('payment')
      const order = crm.orders.find(o => o.externalId === payment.order.externalId && o.site === form.get('site'))
      if (!order) return fail(400, 'Order does not exist.')
      if (!(payment.amount > 0)) return fail(400, 'Errors in the entity format', { amount: 'This value should be between 0 and 9999999999.99.' })
      crm.payments.push({ ...payment, id: 9000 + crm.payments.length, order: order.id })
      return [201, { success: true, id: crm.payments.at(-1).id }]
    }
    if (method === 'POST' && (match = path.match(/^v5\/orders\/payments\/([^/]+)\/edit$/))) {
      const payment = crm.payments.find(p => p.externalId === match[1])
      if (!payment || form.get('by') !== 'externalId') return missing
      const change = json('payment')
      if (!(change.amount > 0)) return fail(400, 'Errors in the entity format', { amount: 'This value should not be blank.' })
      Object.assign(payment, change)
      return [200, { success: true, id: payment.id }]
    }
    if (method === 'POST' && (match = path.match(/^v5\/orders\/([^/]+)\/edit$/))) {
      const order = pick(crm.orders, match[1], form)
      if (!order) return missing
      const { status, ...rest } = json('order')
      Object.assign(order, rest)
      if (!status) return [200, { success: true, id: order.id }]
      if (!crm.statuses[status]) return fail(400, 'Errors in the entity format', { status: 'Status does not exist.' })
      order.status = status
      order.statuses.push(status)
      return [200, { success: true, id: order.id }]
    }
    if (method === 'GET' && (match = path.match(/^v5\/orders\/([^/]+)$/))) {
      const order = pick(crm.orders, match[1], query)
      return order ? [200, { success: true, order: show(order) }] : missing
    }
    return missing
  }

  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const url = new URL(request.url, 'http://crm')
    const path = decodeURIComponent(url.pathname.replace(/^\/api\//, ''))
    crm.log.push(request.method + ' ' + path)
    // Сбой: { path, mode } — down (503 до обработки) или lost (обработано, но ответ потерян).
    const fault = crm.fault && crm.fault.path.test(path) ? crm.fault : null
    let answer
    if (request.headers['x-api-key'] !== 'test-key') answer = fail(403, 'Wrong "apiKey" value.')
    else if (fault?.mode === 'down') answer = [503, { success: false, errorMsg: 'Service unavailable' }]
    else answer = handle(request.method, path, url.searchParams, new URLSearchParams(body))
    if (fault?.mode === 'lost') return request.socket.destroy()
    response.writeHead(answer[0], { 'Content-Type': 'application/json' }).end(JSON.stringify(answer[1]))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  crm.url = 'http://127.0.0.1:' + server.address().port
  crm.close = () => { server.closeAllConnections(); server.close() }
  return crm
}
