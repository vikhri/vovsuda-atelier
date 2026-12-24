import type { Meeting, Order } from './format'

export type StepKind = 'cancelled' | 'handed' | 'outcome' | 'meeting' | 'bill' | 'paying' | 'inbound' | 'stage'
export type Step = { kind: StepKind; meeting: Meeting | null; actions: string[]; main: 'mark' | 'ready' | 'meet' | null }

/**
 * Что показать на ярлыке карточки: закрытый заказ, затем незакрытая примерка, затем счёт и работа по стадии.
 * Пока открыта примерка, смена стадии и отметки стоят ниже, в своих блоках.
 */
export function step(order: Order): Step {
  const held = order.meetings.find(m => m.status === 'held' && !m.outcome) ?? null
  const open = order.meetings.find(m => ['proposed', 'confirmed', 'reschedule'].includes(m.status)) ?? null
  const make = (kind: StepKind, meeting: Meeting | null = null): Step => {
    // Главное действие встречи: подтвердить, отметить состоявшейся или перенести.
    const actions = ['confirm', 'held', 'noshow', 'move', 'request'].filter(a => meeting?.actions.includes(a))
    const main = order.handover.marks.length ? 'mark' : kind === 'bill' || order.frozen ? null
      : order.stage === 'finishing' ? 'ready' : ['sewing', 'fixes'].includes(order.stage) ? 'meet' : null
    return { kind, meeting, actions, main }
  }
  if (order.cancelled) return make('cancelled')
  if (order.handover.state) return make('handed')
  if (held) return make('outcome', held)
  if (open) return make('meeting', open)
  // Счета видит только администратор: у мастера этих данных нет.
  const { billing } = order
  if (billing?.offer?.kind && order.email && (billing.offer.kind === 'stage1' || order.handover.awaiting_payment)) return make('bill')
  if (billing?.invoice) return make('paying')
  if (order.handover.inbound === 'waiting') return make('inbound')
  return make('stage')
}
export const onMeeting = (order: Order) => ['outcome', 'meeting'].includes(step(order).kind)
