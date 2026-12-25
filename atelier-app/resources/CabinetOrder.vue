<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Link, router, useForm } from '@inertiajs/vue3'
import ClientShell from './ClientShell.vue'
import FieldError from './FieldError.vue'
import Icon from './Icon.vue'
import { finished, lowerTitle, openMeeting, photo, type ClientOrder, type ClientPage } from './client'
import { day, meetingTitle, money, whenLong } from './format'
import { CHAT, PHONE, TEL } from './site/links'

const props = defineProps<ClientPage & { order: ClientOrder }>()
const url = computed(() => '/atelier/kabinet/orders/' + props.order.id)
const meeting = computed(() => openMeeting(props.order))
/** Что получилось после действия клиента. */
const said = ref('')

const act = useForm({ action: '', from: '', note: '' })
const asking = ref(false)
const wish = ref<HTMLTextAreaElement>()
async function ask() {
  asking.value = true
  act.clearErrors()
  await nextTick()
  wish.value?.focus()
}
function run(action: 'confirm' | 'request') {
  const at = whenLong(meeting.value!.starts_at)
  act.action = action
  act.from = meeting.value!.status
  act.post(url.value + '/meetings/' + meeting.value!.id, { preserveScroll: true, onSuccess() {
    asking.value = false
    act.reset()
    said.value = action === 'confirm' ? `Готово — ждём вас ${at}.` : 'Запрос на перенос отправлен. Предложим новое время и напишем вам.'
  } })
}

const pay = useForm({ invoice: 0, terms: false })
const agreed = ref(false)
function open() {
  pay.invoice = props.order.invoice!.id
  pay.terms = agreed.value
  pay.post(url.value + '/pay', { preserveScroll: true })
}
// После страницы оплаты узнаём итог: до 10 раз, раз в 3 секунды.
const checking = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let left = 10
function check() {
  if (!props.order.invoice?.started || !left--) {
    checking.value = false
    return
  }
  checking.value = true
  router.post(url.value + '/check', {}, {
    preserveScroll: true, preserveState: true, onFinish() { timer = setTimeout(check, 3000) },
  })
}
onMounted(() => { if (new URLSearchParams(location.search).has('oplata')) check() })
onUnmounted(() => clearTimeout(timer))
watch(() => props.order.paid, (now, before) => { if (now > before) said.value = 'Оплата получена. Спасибо!' })

/** Путь изделия по публичным статусам. Примерка в ремонте видна, только если она есть. */
const steps = computed(() => {
  const { service, handover_method, status, meetings, paid, deposit } = props.order
  const repair = service === 'repair'
  const list = [repair ? ['waiting', 'Ждём вещь'] : ['prepay', 'Предоплата'], ['work', props.statuses.work],
    ...(!repair || meetings.length || status === 'fitting' ? [['fitting', 'Примерка']] : []), ['ready', 'Готово'], ['payment', 'Оплата'],
    ...(handover_method === 'delivery' ? [['sent', 'В доставке'], ['delivered', props.statuses.delivered]] : [['issued', props.statuses.issued]])]
  const now = list.findIndex(([key]) => key === (['paid', 'packing'].includes(status) ? 'payment' : status))
  // Работу могли начать и без предоплаты: тогда этот шаг не отмечен.
  return list.map(([key, title], index) => ({ title, state: index < now || (index === now && finished(props.order))
    ? key === 'prepay' && paid < deposit ? '' : 'done' : index === now ? 'now' : '' }))
})
/** Чего ждать, когда от клиента ничего не нужно. */
const now = computed(() => {
  const { status, handover_method, balance } = props.order
  const delivery = handover_method === 'delivery'
  if (status === 'cancelled') return ['Заказ отменён', props.order.refunds.length ? 'Возврат денег — ниже, в разделе «Оплата».' : 'Если это ошибка, позвоните в ателье.']
  if (status === 'waiting') return ['Ждём вещь в ателье', 'Начнём, когда вещь будет у нас. О времени договоритесь с администратором.']
  if (status === 'prepay' || status === 'payment') return [props.statuses[status], 'Счёт появится здесь, мы пришлём письмо.']
  if (status === 'fitting') return ['Ожидается примерка', 'Предложим время и напишем вам.']
  if (status === 'ready' && balance > 0) {
    return ['Изделие готово', delivery ? 'Посчитаем доставку и пришлём счёт.' : 'Приходите посмотреть. Остаток оплатите, когда всё проверите.']
  }
  if (['ready', 'paid', 'packing'].includes(status)) return delivery ? ['Изделие готово', 'Передадим его в доставку и напишем вам.'] : ['Можно забирать', 'О времени договоритесь с администратором ателье.']
  if (status === 'sent') return ['Передано в доставку', 'Изделие уже в пути.']
  if (finished(props.order)) return ['Вопрос по посадке?', 'Позвоните или напишите в ателье, контакты ниже.']
  return ['В работе', 'Когда понадобится примерка, предложим время.']
})

/** Файл для календаря: время ателье — московское, встреча на час. */
function calendar() {
  const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d+/g, '')
  const start = new Date(meeting.value!.starts_at.slice(0, 16).replace(' ', 'T') + ':00+03:00')
  const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VOVSUDA//Atelier//RU', 'BEGIN:VEVENT',
    `UID:atelier-${props.order.id}-${meeting.value!.id}@vovsuda.com`, 'DTSTAMP:' + stamp(new Date()), 'DTSTART:' + stamp(start),
    'DTEND:' + stamp(new Date(start.getTime() + 36e5)), `SUMMARY:${meetingTitle(meeting.value!)} в ателье VOVSUDA`,
    'LOCATION:Москва\\, пер. Семеновский\\, 19 (3 этаж)', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }))
  link.download = 'atelier-vovsuda.ics'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
</script>

<template>
  <ClientShell :stand="stand" current="orders">
    <main class="page">
      <Link class="back-link" href="/atelier/kabinet"><Icon name="back" /> Все заказы</Link>
      <p v-if="said" class="notice" role="status"><Icon name="check" />{{ said }}</p>
      <article class="ocard" :class="{ plain: !photo(order) }" aria-labelledby="title">
        <div v-if="photo(order)" class="ocard-photo"><img :src="photo(order)!" :alt="order.garment"></div>
        <div class="label on-taupe">
          <div class="ohead"><h1 id="title">{{ order.garment }}</h1><div class="no">Заказ № {{ order.id }} · {{ services[order.service] ?? order.service }}</div></div>
          <div class="nexts">
            <section v-if="meeting" class="next" aria-label="Ближайшая примерка">
              <template v-if="meeting.status === 'reschedule'">
                <div class="what">Вы попросили перенести: {{ lowerTitle(meeting) }}</div>
                <div class="when"><s>{{ whenLong(meeting.starts_at) }}</s></div>
                <p class="note"><template v-if="meeting.wish">Ваше пожелание: «{{ meeting.wish }}». </template>Предложим новое время и напишем вам.</p>
              </template>
              <template v-else>
                <div class="what">{{ meetingTitle(meeting) }} {{ meeting.status === 'proposed' ? '— ателье предлагает время' : 'подтверждена' }}</div>
                <div class="when">{{ whenLong(meeting.starts_at) }}</div>
                <p v-if="meeting.status === 'confirmed'" class="note">Напомним накануне письмом. Адрес: Москва, пер. Семеновский, 19 (3 этаж).</p>
                <div v-if="!asking && meeting.actions.length" class="acts">
                  <template v-if="meeting.status === 'proposed'">
                    <button type="button" class="btn" :disabled="act.processing" @click="run('confirm')">Подтвердить</button>
                    <button type="button" class="btn ghost" :disabled="act.processing" @click="ask">Нужно другое время</button>
                  </template>
                  <template v-else>
                    <button type="button" class="btn ghost sm" @click="calendar"><Icon name="cal" small /> Добавить в календарь</button>
                    <button type="button" class="link" :disabled="act.processing" @click="ask">Не получится прийти</button>
                  </template>
                </div>
                <form v-if="asking" @submit.prevent="run('request')">
                  <div class="field">
                    <label for="wish">Когда вам удобно?</label>
                    <textarea id="wish" ref="wish" v-model="act.note" class="textarea" maxlength="500" required
                      placeholder="Например, будни после 18:00 или суббота днём" :aria-invalid="!!act.errors.note" aria-describedby="e-wish"></textarea>
                    <FieldError v-if="act.errors.note" id="e-wish">Напишите хотя бы примерно: дни или время</FieldError>
                  </div>
                  <div class="acts">
                    <button class="btn" :disabled="act.processing">Попросить перенос</button>
                    <button type="button" class="btn ghost" @click="asking = false">Отмена</button>
                  </div>
                </form>
                <FieldError v-if="act.hasErrors && !act.errors.note">{{ act.errors.action || 'Обновите страницу и повторите' }}</FieldError>
              </template>
            </section>
            <section v-if="order.invoice" class="next" aria-label="Счёт">
              <div class="what">Счёт. {{ order.invoice.title }}</div>
              <div class="when">{{ money(order.invoice.amount) }}</div>
              <p v-if="order.invoice.delivery" class="note">Вместе с доставкой {{ money(order.invoice.delivery) }}</p>
              <p v-if="checking && order.invoice.started" class="note" role="status">Проверяем оплату, это займёт несколько секунд…</p>
              <form v-if="online" @submit.prevent="open">
                <template v-if="order.terms && !order.terms_at">
                  <h2>Условия заказа</h2>
                  <p class="terms-text" tabindex="0" role="region" aria-label="Условия заказа">{{ order.terms }}</p>
                  <label class="check"><input v-model="agreed" type="checkbox" required><span>Согласен(на) с условиями</span></label>
                </template>
                <div><button class="btn" :class="{ loading: pay.processing }" :disabled="pay.processing">
                  {{ order.invoice.started ? 'Продолжить оплату' : 'Оплатить' }} {{ money(order.invoice.amount) }}</button></div>
              </form>
              <p v-else class="note">Онлайн-оплата пока недоступна. Напишите или позвоните в ателье.</p>
              <FieldError v-if="pay.hasErrors">{{ (pay.errors as Record<string, string>).pay || 'Обновите страницу' }}</FieldError>
            </section>
            <section v-if="!meeting && !order.invoice" class="next" aria-label="Сейчас">
              <div class="what">{{ finished(order) && !order.cancelled ? statuses[order.status] : 'Сейчас' }}</div>
              <div class="when">{{ now[0] }}</div>
              <p class="note">{{ now[1] }}</p>
            </section>
          </div>
          <dl class="lfields">
            <div class="tagrow"><dt class="label-key">Статус</dt><dd class="label-val">{{ statuses[order.status] }}</dd></div>
            <div class="tagrow"><dt class="label-key">{{ finished(order) ? 'Срок' : 'Дата выдачи' }}</dt><dd class="label-val">{{ day(order.due) }}</dd></div>
            <div class="tagrow"><dt class="label-key">Получение</dt><dd class="label-val">{{ methods[order.handover_method] }}</dd></div>
            <div class="tagrow"><dt class="label-key">{{ order.balance > 0 && !order.cancelled ? 'Осталось оплатить' : 'Оплачено' }}</dt>
              <dd class="label-val">{{ money(order.balance > 0 && !order.cancelled ? order.balance : order.paid) }}</dd></div>
          </dl>
        </div>
      </article>
      <div class="below">
        <div>
          <template v-if="!order.cancelled">
            <h2>Путь изделия</h2>
            <ol class="rail" :style="{ '--steps': steps.length }">
              <li v-for="step in steps" :key="step.title" :class="step.state" :aria-current="step.state === 'now' ? 'step' : undefined">{{ step.title }}</li>
            </ol>
          </template>
          <h2>Примерки</h2>
          <p v-if="!order.meetings.length" class="muted">{{ order.service === 'repair' ? 'Примерок не было. Если понадобится, предложим время.' : 'Примерок ещё не было. Предложим время, когда изделие будет готово к первой.' }}</p>
          <ul v-else class="meetlist">
            <li v-for="item in order.meetings" :key="item.id">
              <span>{{ meetingTitle(item) }} · {{ whenLong(item.starts_at) }}</span>
              <span class="tag" :class="{ light: ['held', 'noshow'].includes(item.status) }">
                {{ item.status === 'proposed' ? 'Ждём вашего ответа' : meetingStatuses[item.status] }}</span>
            </li>
          </ul>
        </div>
        <aside>
          <section class="side-block">
            <h2>Оплата</h2>
            <dl class="money">
              <dt>Стоимость</dt><dd>{{ money(order.price) }}</dd>
              <template v-if="order.split">
                <dt class="sub">Этап 1, до начала работы</dt><dd class="sub">{{ money(order.deposit) }}</dd>
                <dt class="sub">Этап 2, до выдачи</dt><dd class="sub">{{ money(order.price - order.deposit) }}</dd>
              </template>
              <template v-if="order.delivery"><dt>Доставка</dt><dd>{{ money(order.delivery) }}</dd></template>
              <template v-for="(payment, index) in order.payments" :key="index">
                <dt>Оплачено {{ day(payment.created_at) }}</dt><dd>{{ money(payment.amount) }}</dd>
              </template>
              <template v-for="(refund, index) in order.refunds" :key="'r' + index">
                <dt>{{ refund.done ? 'Возврат' : 'Возврат, обрабатывается' }} {{ day(refund.created_at) }}
                  <small><template v-if="refund.withheld">Удержано {{ money(refund.withheld) }}. </template>{{ refund.reason }}</small></dt>
                <dd>{{ money(refund.amount) }}</dd>
              </template>
              <template v-if="!order.cancelled"><dt class="total">Осталось оплатить</dt><dd class="total">{{ money(order.balance) }}</dd></template>
            </dl>
            <details v-if="order.terms && order.terms_at" class="terms">
              <summary>Условия заказа, подтверждены {{ day(order.terms_at) }}</summary>
              <p>{{ order.terms }}</p>
            </details>
          </section>
          <section class="side-block"><h2>Уведомления</h2><p>О примерках, счетах и готовности пишем на {{ email }}.</p></section>
          <section class="side-block">
            <h2>Связаться с ателье</h2>
            <div class="contacts">
              <a :href="TEL"><Icon name="phone" /> {{ PHONE }}</a>
              <a :href="CHAT" target="_blank" rel="noopener"><Icon name="chat" /> Написать в Telegram</a>
            </div>
          </section>
        </aside>
      </div>
    </main>
  </ClientShell>
</template>
