import { DONE, FINISHED, TALKS } from './queue'
import { journalAt, meetingTitle, money, when, type Order, type Titles } from './format'

export type Entry = { at: string; time: string; text: string; author: string }

/** Общая история заказа, новые записи сверху: стадии, примерки, получение, почта и стоимость. Мастеру сервер отдаёт только его часть. */
export function story(order: Order, titles: Titles): Entry[] {
  const list: Omit<Entry, 'time'>[] = []
  const stage = (key: string) => key === DONE ? FINISHED : TALKS[key] ?? titles.stages[key] ?? titles.pastStages[key] ?? key
  for (const h of order.history) {
    list.push({ at: h.created_at, author: h.author, text: h.from_stage === null ? `Заказ создан, стадия «${stage(h.to_stage)}»`
      : h.revert ? `Возврат в «${stage(h.to_stage)}» из «${stage(h.from_stage)}»` : `${stage(h.from_stage)} → ${stage(h.to_stage)}` })
  }
  for (const meeting of order.meetings) {
    meeting.history.forEach((h, i) => {
      const before = meeting.history[i - 1]
      const time = before && before.starts_at !== h.starts_at ? `${when(before.starts_at)} → ${when(h.starts_at)}` : when(h.starts_at)
      list.push({ at: h.created_at, author: h.author, text: [meetingTitle(meeting), titles.meetingStatuses[h.to].toLowerCase(), time, h.note ? `«${h.note}»` : ''].filter(Boolean).join(' · ') })
    })
    if (meeting.outcome) list.push({ at: meeting.outcome_at!, author: meeting.outcome_author ?? '', text: `${meetingTitle(meeting)} · записан итог` })
  }
  const value = (field: string, v: string | null) => ({
    handover_method: titles.methods, handover_state: titles.handoverStates, inbound_state: titles.inboundStates,
  } as Record<string, Record<string, string>>)[field]?.[v ?? ''] ?? v
  for (const h of order.handover.history) {
    list.push({ at: h.created_at, author: h.author, text: h.revert ? `Отменена отметка «${value(h.field, h.from)}»`
      : h.field === 'handover_method' ? 'Способ получения: ' + value(h.field, h.to)
        : h.field === 'shipment' ? 'Отправление: ' + (h.to ?? 'не указано') : String(value(h.field, h.to)) })
  }
  for (const h of order.email_history ?? []) {
    list.push({ at: h.created_at, author: h.author, text: `Почта для кабинета: ${h.from || 'без почты'} → ${h.to || 'без почты'}` })
  }
  const change = ([from, to]: [number, number]) => `${money(from)} → ${money(to)}`
  for (const h of order.price_history ?? []) {
    list.push({ at: h.created_at, author: h.author, text: [h.price[0] !== h.price[1] ? 'Стоимость: ' + change(h.price) : '',
      h.deposit[0] !== h.deposit[1] ? 'Этап 1: ' + change(h.deposit) : ''].filter(Boolean).join(' · ') })
  }
  return list.map((entry, i) => ({ ...entry, i })).sort((a, b) => a.at === b.at ? b.i - a.i : a.at < b.at ? 1 : -1)
    .map(({ at, text, author }) => ({ at, text, author, time: journalAt(at) }))
}
