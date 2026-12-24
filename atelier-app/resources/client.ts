import { meetingTitle } from './format'
import { models } from './models'

export type ClientMeeting = { id: number; status: string; starts_at: string; n: number | null; wish: string | null; actions: string[] }
export type ClientOrder = {
  id: number; garment: string; service: string; status: string; due: string; handover_method: string; photo: string | null
  price: number; deposit: number; paid: number; balance: number; delivery: number; split: boolean; cancelled: boolean
  invoice: { id: number; title: string; amount: number; delivery: number; started: boolean } | null
  refunds: { amount: number; withheld: number; reason: string; done: boolean; created_at: string }[]
  terms: string | null; terms_at: string | null
  payments: { amount: number; created_at: string }[]
  meetings: ClientMeeting[]
}
export type ClientPage = {
  email: string
  services: Record<string, string>
  statuses: Record<string, string>
  meetingStatuses: Record<string, string>
  methods: Record<string, string>
  online: boolean
  stand: boolean
}

/** Фото из своей заявки, а у модели из коллекции — её снимок. Иначе показываем ярлык без фото. */
export const photo = (order: ClientOrder) => order.photo ?? models.find(([name]) => name === order.garment)?.[2] ?? null
/** Встреча, по которой ещё есть что ждать или решать. */
export const openMeeting = (order: ClientOrder) =>
  order.cancelled ? undefined : order.meetings.find(m => ['proposed', 'confirmed', 'reschedule'].includes(m.status))
export const finished = (order: ClientOrder) => ['issued', 'delivered', 'cancelled'].includes(order.status)
export const lowerTitle = (meeting: ClientMeeting) => meetingTitle(meeting).toLowerCase()
