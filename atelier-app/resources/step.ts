import { INVOICE, lower, meetingTitle, money, when, whenLong, type Meeting, type Order, type Titles } from './format'
import type { IconName } from './Icon.vue'

/** Блоки карточки. */
export const BLOCKS = {
  stage: 'Стадия', task: 'Задание', notes: 'Комментарий мастеру', admin_notes: 'Заметки по заказу', feed: 'Заметки и фото',
  meet: 'Примерки', client: 'Клиент', pay: 'Оплата', hand: 'Получение', letters: 'Письма клиенту', crm: 'RetailCRM',
}
export type Block = keyof typeof BLOCKS
/** Действие, которое нужно сделать сейчас. Его кнопка одна на карточке закрашена. */
export type Main = 'charge' | 'confirm' | 'held' | 'move' | 'outcome' | 'meet' | 'bill' | 'email' | 'refund' | 'receive' | 'issue' | 'send' | 'deliver'
export type Step = {
  title: string; meta: string; block: Block | null; main: Main | null
  /** Коротко, для карточки на доске. */
  short: string; icon: IconName; alert: boolean
}

export const heldMeeting = (order: Order) => order.meetings.find(m => m.status === 'held' && !m.outcome) ?? null
export const openMeeting = (order: Order) => order.meetings.find(m => ['proposed', 'confirmed', 'reschedule'].includes(m.status)) ?? null
const today = () => new Date().toLocaleDateString('sv')
/** День примерки наступил: можно отмечать, состоялась ли она. */
export const arrived = (meeting: Meeting) => meeting.starts_at.slice(0, 10) <= today()

/** На согласовании важнее всего последняя договорённость: первая строка заметок. */
export function talking(notes?: string | null) {
  const line = notes?.trim().split('\n')[0]
  return !line ? 'Согласовать детали' : line.length > 80 ? line.slice(0, 80) + '…' : line
}

/**
 * Что сейчас нужно по заказу: завершённый заказ, затем незакрытая примерка, затем оплата, вещь и выдача, затем работа по стадии.
 * Права и допустимые действия задаёт сервер, здесь только порядок.
 */
export function step(order: Order, titles: Titles): Step {
  const make = (title: string, meta: string, block: Block | null = null, main: Main | null = null, short = '',
    icon: IconName = 'arrow', alert = false): Step => ({ title, meta, block, main, short, icon, alert })
  const { billing, handover } = order
  const give = handover.marks.find(name => name === 'issue' || name === 'send') as Main | undefined

  if (order.cancelled) {
    if (billing?.refundable && !billing.refunds.length) {
      return make('Решите, сколько денег вернуть', 'Заказ отменён, а оплата осталась у ателье', 'pay', 'refund', 'Решить о возврате денег', 'alert', true)
    }
    return make('Заказ отменён', give ? 'Вещь и ткань можно отдать без оплаты' : '', give ? 'hand' : null)
  }
  if (handover.state === 'sent') return make('Изделие в доставке', 'Отметьте, когда клиент его получит', 'hand', 'deliver', 'Отметить доставку', 'out')
  if (handover.state) return make('Заказ закончен', '')

  if (order.talk) return make('Согласование', '', null, null, talking(order.admin_notes), 'chat')
  const held = heldMeeting(order)
  if (held) return make('Запишите итог: ' + lower(meetingTitle(held)), 'Правки и что делать дальше', 'meet', 'outcome', 'Записать итог примерки', 'alert', true)
  const open = openMeeting(order)
  if (open?.status === 'reschedule') return make('Клиент просит перенести примерку', 'Предложите новое время', 'meet', 'move', 'Просит перенос примерки', 'alert', true)
  if (open?.status === 'proposed') {
    return make('Ждём, подтвердит ли клиент время примерки', whenLong(open.starts_at), 'meet', 'confirm', `Примерка ${when(open.starts_at)}, ждём ответа`, 'cal')
  }
  if (open && arrived(open)) {
    return make('Отметьте, состоялась ли примерка', whenLong(open.starts_at), 'meet', 'held', `Примерка ${when(open.starts_at)}`, 'cal')
  }
  if (open) return make('Примерка назначена, время подтверждено', whenLong(open.starts_at), 'meet', null, `Примерка ${when(open.starts_at)}`, 'cal')

  // Стадии оплаты. Счета видит только администратор: у мастера этих данных нет.
  if (order.stage === 'prepay' || handover.awaiting_payment) {
    if (billing?.invoice) {
      return make('Ждём оплату: ' + INVOICE[billing.invoice.kind] + ', ' + money(billing.invoice.amount),
        billing.invoice.paying ? 'Клиент начал оплату' : 'Клиент видит счёт в кабинете', 'pay', null, 'Ждём оплату', 'ruble')
    }
    if (billing && !order.email) return make('Укажите почту клиента', 'Счёт уйдёт сразу после этого', 'client', 'email', 'Нет почты для счёта', 'alert', true)
    if (billing?.offer?.kind) return make('Выставьте счёт: ' + INVOICE[billing.offer.kind], 'Прежний счёт отозван', 'pay', 'bill', 'Выставить счёт', 'ruble')
    return order.stage === 'prepay' ? make('Ждём предоплату', 'Работу начинаем после неё', null, null, 'Ждём предоплату', 'ruble')
      : make('Ждём оплату', 'Изделие отдаём после полной оплаты', null, null, 'Ждём оплату', 'ruble')
  }
  if (handover.inbound === 'waiting') return make('Ждём вещь от клиента', 'Отметьте, когда она будет в ателье', 'hand', 'receive', 'Ждём вещь от клиента', 'bag')
  if (give) {
    const paid = order.stage === 'payment' ? 'Оплачено, можно ' : 'Можно '
    return give === 'issue' ? make('Изделие можно отдавать', 'Всё готово и оплачено', 'hand', give, paid + 'отдавать', 'check')
      : make('Изделие можно отправлять', 'Всё готово и оплачено', 'hand', give, paid + 'отправлять', 'check')
  }

  const ready = `«${titles.stages.ready}»`
  if (order.stage === 'ready') {
    if (handover.method === 'delivery') {
      return order.moves.includes('payment') ? make('Выставьте счёт с доставкой', 'Спросим её стоимость, счёт уйдёт клиенту сам', 'stage', 'charge', 'Счёт с доставкой', 'ruble')
        : make('Готово к отправке', 'Счёт с доставкой выставляет администратор', null, null, 'Счёт выставит администратор', 'ruble')
    }
    return make('Покажите изделие клиенту', 'Если всё хорошо, счёт на остаток уйдёт клиенту сам', 'stage', 'charge', 'Показать клиенту', 'check')
  }
  const last = order.meetings.at(-1)
  if (order.stage === 'fitting') {
    return last?.status === 'noshow' ? make('Клиент не пришёл: назначьте новую примерку', 'Предложите другое время', 'meet', 'meet', 'Назначить новую примерку', 'alert', true)
      : make('Назначьте примерку', 'Предложите клиенту время', 'meet', 'meet', 'Назначить примерку', 'cal')
  }
  const fitted = order.meetings.filter(m => m.status === 'held').at(-1)
  if (fitted && ['rework', 'again'].includes(fitted.decision ?? '')) {
    return make('Внесите правки после примерки', `Потом назначьте ещё одну примерку или выберите стадию ${ready}`, 'stage', null, 'Правки после примерки')
  }
  if (order.service === 'repair' || fitted) {
    return make('Закончите работу над изделием', `Потом выберите стадию ${ready}` + (fitted ? '' : '. Примерку назначьте, если она нужна'), 'stage')
  }
  return make('Назначьте примерку, когда изделие будет к ней готово', 'Заказ сам встанет в «' + titles.stages.fitting + '»', 'meet', 'meet', 'Назначить примерку', 'cal')
}

export type Problem = { text: string; block: Block }
/** Деньги, письма и CRM: что не прошло и ждёт администратора. */
export function problems(order: Order): Problem[] {
  const list: Problem[] = []
  if (order.billing?.refunds.some(r => r.state === 'failed')) list.push({ text: 'Возврат не прошёл', block: 'pay' })
  if (order.billing?.receipts.some(r => r.state === 'failed')) list.push({ text: 'Чек не прошёл', block: 'pay' })
  if (order.crm?.state === 'choice') list.push({ text: 'RetailCRM: выбрать клиента', block: 'crm' })
  if (order.crm?.state === 'failed') list.push({ text: 'Не передан в RetailCRM', block: 'crm' })
  if (order.notices?.some(n => n.state === 'failed')) list.push({ text: 'Письмо не отправлено', block: 'letters' })
  return list
}
