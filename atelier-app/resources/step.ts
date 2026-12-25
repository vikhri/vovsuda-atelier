import { INVOICE, lower, meetingTitle, money, when, whenLong, type Meeting, type Order, type Titles } from './format'
import type { IconName } from './Icon.vue'

/** Блоки карточки: к ним ведут подсказка «Сейчас» и предупреждения. */
export const BLOCKS = {
  stage: 'Стадия', task: 'Задание', meet: 'Примерки', client: 'Клиент', pay: 'Оплата', hand: 'Получение',
  letters: 'Письма клиенту', crm: 'RetailCRM',
}
export type Block = keyof typeof BLOCKS
/** Действие, которое нужно сделать сейчас. Его кнопка одна на карточке закрашена. */
export type Main = 'confirm' | 'held' | 'move' | 'outcome' | 'meet' | 'bill' | 'email' | 'refund' | 'receive' | 'issue' | 'send' | 'deliver' | 'ready'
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

/**
 * Что сейчас нужно по заказу: закрытый заказ, затем незакрытая примерка, затем счёт, вещь и выдача, затем работа по стадии.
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

  // Счета видит только администратор: у мастера этих данных нет.
  const due = billing?.offer?.kind && (billing.offer.kind === 'stage1' || handover.awaiting_payment) ? billing.offer.kind : null
  if (due && !order.email) return make('Укажите почту клиента', 'Без неё не выставить счёт', 'client', 'email', 'Нет почты для счёта', 'chat')
  if (due) {
    return make('Выставьте счёт: ' + INVOICE[due], due === 'stage1' ? 'Он оплачивается до начала работы' : 'Изделие отдаём после полной оплаты',
      'pay', 'bill', 'Выставить счёт', 'ruble')
  }
  if (billing?.invoice) {
    return make('Ждём оплату: ' + INVOICE[billing.invoice.kind] + ', ' + money(billing.invoice.amount),
      billing.invoice.paying ? 'Клиент начал оплату' : 'Клиент видит счёт в кабинете', 'pay', null, 'Ждём оплату', 'ruble')
  }
  if (handover.awaiting_payment) return make('Ждём оплату', 'Счёт выставляет администратор', null, null, 'Ждём оплату', 'ruble')
  if (handover.inbound === 'waiting') return make('Ждём вещь от клиента', 'Отметьте, когда она будет в ателье', 'hand', 'receive', 'Ждём вещь от клиента', 'bag')
  if (give) {
    return give === 'issue' ? make('Изделие можно отдавать', 'Всё готово и оплачено', 'hand', give, 'Можно отдавать', 'check')
      : make('Изделие можно отправлять', 'Всё готово и оплачено', 'hand', give, 'Можно отправлять', 'check')
  }

  const ready = titles.stages.ready
  if (order.stage === 'finishing') return make('Закончите отделку', `Потом переведите заказ в «${ready}»`, 'stage', 'ready')
  if (order.service === 'repair' && order.moves.includes('ready')) {
    return make('Закончите работу над вещью', `Потом переведите заказ в «${ready}». Примерку назначьте, если она нужна`, 'stage', 'ready')
  }
  if (order.can_meet && ['sewing', 'fixes'].includes(order.stage)) {
    return make(order.stage === 'fixes' ? 'Назначьте следующую примерку' : 'Назначьте примерку', 'Предложите клиенту время', 'meet', 'meet', 'Назначить примерку', 'cal')
  }
  return make(titles.stages[order.stage] ?? order.stage, '')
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

/** Показать блок карточки и поставить на него фокус. */
export function goTo(block: Block) {
  const target = document.getElementById('b-' + block)
  if (target instanceof HTMLDetailsElement) target.open = true
  target?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' })
  target?.focus({ preventScroll: true })
}
