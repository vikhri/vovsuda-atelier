<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { router } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import CardHead from './CardHead.vue'
import DateField from './DateField.vue'
import FieldError from './FieldError.vue'
import Files from './Files.vue'
import Icon from './Icon.vue'
import NoteBlock from './NoteBlock.vue'
import OrderFeed from './OrderFeed.vue'
import OrderFolds from './OrderFolds.vue'
import RequestFolds from './RequestFolds.vue'
import SaveState from './SaveState.vue'
import StageSelect from './StageSelect.vue'
import { isDate } from './date'
import { editor, lacking, NEED, useDraft } from './draft'
import { money, tel, whenLong, type Order, type OrderRequest, type Titles } from './format'
import { agree, moving } from './move'
import { openMeeting } from './step'
import { NICK_ERROR, NICK_RULE, nickUrl } from './telegram'

/**
 * Согласование: все поля заказа в карточке, введённое сохраняется само. Один экран для заявки, нового заказа
 * и заказа, который вернули из работы. Когда всё заполнено, внизу одна кнопка.
 */
const props = defineProps<{ request?: OrderRequest; order?: Order; uuid?: string; titles: Titles; heard: Record<string, string> }>()
/** Новый заказ получил номер: адрес карточки меняется, сама она остаётся. */
const emit = defineEmits<{ created: [id: number] }>()

const from = props.order ?? props.request
const rubles = (kopecks?: number | null) => kopecks ? String(kopecks / 100) : ''
const form = reactive({
  service: from?.service ?? '', garment: from?.garment ?? '', due: from?.due?.slice(0, 10) ?? '',
  customer: from?.customer ?? '', phone: from?.phone ?? '', email: from?.email ?? '', telegram: from?.telegram ?? '', no_telegram: from?.no_telegram ?? false,
  price: rubles(from?.talk?.price), deposit: rubles(from?.talk?.deposit),
})
type Key = keyof typeof form
const id = ref(props.order?.id ?? null)
const uuid = props.uuid ?? props.order?.talk?.uuid
const own = { uuid }
function got(answer: { id?: number | null }) {
  if (!answer.id || id.value) return
  id.value = answer.id
  emit('created', answer.id)
}
const talkUrl = () => props.request ? `/atelier/requests/${props.request.id}/talk` : '/atelier/orders/talk'
const notesUrl = computed(() => props.request ? `/atelier/requests/${props.request.id}/notes` : id.value ? `/atelier/orders/${id.value}/notes` : '/atelier/orders/talk')
const { errors, failed, state, save, typed, stop } = useDraft(form, talkUrl, () => own, got)

const closed = computed(() => props.request ? props.request.status === 'closed' : !!props.order?.cancelled)
const repair = computed(() => form.service === 'repair')
const paid = computed(() => props.order?.billing?.paid ?? 0)
/** Первый этап — половина стоимости, пока администратор не задал его сам. После оплаты он уже не меняется. */
const half = (price: string) => {
  const value = Number(price.replace(',', '.'))
  return value > 0 ? String(Math.round(value * 50) / 100) : ''
}
watch(() => form.price, (now, before) => {
  if (!paid.value && (form.deposit === '' || form.deposit === half(before))) form.deposit = half(now)
})
watch(repair, now => { if (!now && form.deposit === '') form.deposit = half(form.price) })

const missing = computed(() => Object.keys(NEED).filter(key => {
  const value = String(form[key as Key]).trim()
  return !value || errors[key] || (key === 'due' && !isDate(value)) || (key === 'price' && !half(value))
}))
/** Ник из поля: в нём может быть и @ник, и ссылка. */
const nick = computed(() => NICK_RULE.test(form.telegram.trim()) ? form.telegram.trim().replace(/\/?(\?.*)?$/, '').split(/[/@]/).at(-1)! : '')
const visit = computed(() => props.order ? openMeeting(props.order) : null)
async function focus(field: string) {
  await nextTick()
  const input = document.getElementById('o-' + field)
  input?.scrollIntoView({ block: 'center' })
  input?.focus({ preventScroll: true })
}
const hand = () => agree({ request: props.request, order: () => id.value }, props.titles)
onMounted(() => {
  editor.value = { missing: () => missing.value, focus }
  if (lacking.value) setTimeout(() => { focus(lacking.value); lacking.value = '' })
})
onBeforeUnmount(() => { editor.value = null; stop() })
const wrong = computed(() => props.request?.notices.some(n => n.state === 'failed'))
</script>

<template>
  <CardHead :title="form.garment.trim() || 'Новый заказ'" :who="form.customer.trim() || (id || request ? 'Без имени' : undefined)"
    :no="request ? 'заявка № ' + request.id : '№ ' + id" />
  <div v-if="wrong" class="wrongs"><p class="notice alert"><Icon name="alert" />Письмо не отправлено</p></div>
  <Blk id="stage">
    <StageSelect v-if="request || order" :request="request" :order="order" :titles="titles" />
    <select v-else class="stage" data-place="talk" aria-label="Стадия" disabled><option>Согласование</option></select>
    <p v-if="visit" class="muted">Назначена примерка: {{ whenLong(visit.starts_at) }}. Если время не подходит, предупредите клиента.</p>
  </Blk>
  <div class="grid2" data-auto>
    <div class="stack">
      <Blk id="task">
        <fieldset class="pair2 long" :disabled="closed" @input="typed" @change="save()">
          <div class="field wide">
            <label for="o-service">Услуга</label>
            <select id="o-service" v-model="form.service" class="select">
              <option value="" disabled>Выберите услугу</option>
              <option v-for="(title, key) in titles.services" :key="key" :value="key">{{ title }}</option>
            </select>
          </div>
          <div class="field">
            <label for="o-garment">Изделие</label>
            <input id="o-garment" v-model="form.garment" class="input" maxlength="150" autocomplete="off" :aria-invalid="!!errors.garment">
            <FieldError v-if="errors.garment">Проверьте изделие</FieldError>
          </div>
          <div class="field">
            <label for="o-due">Срок</label>
            <DateField id="o-due" v-model="form.due" :invalid="!!errors.due" describedby="oe-due" @done="save()" />
            <FieldError v-if="errors.due" id="oe-due">Проверьте дату</FieldError>
          </div>
        </fieldset>
        <template v-if="request">
          <h4>Пожелания клиента</h4>
          <p :class="request.wishes ? 'pre note' : 'muted'">{{ request.wishes || 'Без пожеланий.' }}</p>
        </template>
        <template v-if="request ? request.reference_url || request.files.length : order && (order.reference || order.attachments.length)">
          <h4>Пример и файлы</h4>
          <p v-if="request?.reference_url ?? order?.reference"><a :href="(request?.reference_url ?? order?.reference)!" target="_blank" rel="noopener noreferrer nofollow">{{ request?.reference_url ?? order?.reference }}</a></p>
          <Files :files="request?.files ?? order!.attachments" />
        </template>
      </Blk>
      <NoteBlock field="notes" :text="request ? request.notes ?? request.wishes : order?.notes ?? null" :url="notesUrl" :extra="own" @saved="got" />
      <NoteBlock field="admin_notes" :text="(request ?? order)?.admin_notes ?? null" :url="notesUrl" :extra="own" @saved="got" />
      <OrderFeed v-if="order?.history.length" :id="order.id" admin />
    </div>
    <div class="stack">
      <Blk id="client">
        <fieldset :disabled="closed" @input="typed" @change="save()">
          <div class="field">
            <label for="o-customer">Имя и фамилия</label>
            <input id="o-customer" v-model="form.customer" class="input" maxlength="120" autocomplete="off" :aria-invalid="!!errors.customer">
            <FieldError v-if="errors.customer">Проверьте имя</FieldError>
          </div>
          <div class="field">
            <label for="o-phone">Телефон</label>
            <div class="inline">
              <input id="o-phone" v-model="form.phone" class="input" type="tel" autocomplete="off" :aria-invalid="!!errors.phone">
              <a v-if="form.phone.trim()" class="btn ghost" :href="tel(form.phone)" aria-label="Позвонить" title="Позвонить"><Icon name="phone" /></a>
            </div>
            <FieldError v-if="errors.phone">Проверьте телефон</FieldError>
          </div>
          <div class="field">
            <label for="o-email">Почта <span class="opt">— для кабинета и счёта</span></label>
            <input id="o-email" v-model="form.email" class="input" type="email" maxlength="255" autocomplete="off" :aria-invalid="!!errors.email">
            <FieldError v-if="errors.email">Проверьте почту</FieldError>
          </div>
          <div class="field">
            <label for="o-telegram">Ник в Telegram</label>
            <div class="inline">
              <input id="o-telegram" v-model="form.telegram" class="input" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false"
                :disabled="form.no_telegram" :aria-invalid="!!errors.telegram" aria-describedby="oe-telegram">
              <a v-if="nick && !form.no_telegram" class="btn ghost" :href="nickUrl(nick)" target="_blank" rel="noopener noreferrer" aria-label="Написать в Telegram" title="Написать в Telegram"><Icon name="chat" /></a>
            </div>
            <FieldError v-if="errors.telegram" id="oe-telegram">{{ NICK_ERROR }}</FieldError>
          </div>
          <label class="check"><input v-model="form.no_telegram" type="checkbox">Нет Telegram или неудобно в нём</label>
        </fieldset>
      </Blk>
      <Blk id="pay">
        <fieldset class="pair2" :disabled="closed" @input="typed" @change="save()">
          <div class="field" :class="{ wide: repair }">
            <label for="o-price">Стоимость, ₽</label>
            <input id="o-price" v-model="form.price" class="input" inputmode="decimal" autocomplete="off" :aria-invalid="!!errors.price">
            <FieldError v-if="errors.price">Проверьте сумму</FieldError>
          </div>
          <div v-if="!repair" class="field">
            <label for="o-deposit">Первый этап, ₽</label>
            <input id="o-deposit" v-model="form.deposit" class="input" inputmode="decimal" autocomplete="off" :readonly="!!paid" :aria-invalid="!!errors.deposit">
            <FieldError v-if="errors.deposit">Проверьте сумму</FieldError>
          </div>
          <p v-if="paid" class="hint wide">Уже оплачено {{ money(paid) }}. Эти деньги учтём.</p>
        </fieldset>
      </Blk>
    </div>
  </div>
  <RequestFolds v-if="request" :request="request" :heard="heard" />
  <OrderFolds v-else-if="order" :order="order" :titles="titles" />
  <div v-if="!closed" class="agree">
    <button v-if="!missing.length" type="button" class="btn" :class="{ loading: moving }" :disabled="!!moving" @click="hand">Согласовано, передать в работу</button>
    <p v-else>Чтобы передать в работу, укажите {{ missing.map(key => NEED[key]).join(', ') }}</p>
    <SaveState :state="state" :failed="failed" @retry="save()" />
  </div>
</template>
