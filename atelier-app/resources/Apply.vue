<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { router, useForm } from '@inertiajs/vue3'
import ClientShell from './ClientShell.vue'
import DateField from './DateField.vue'
import FieldError from './FieldError.vue'
import Icon from './Icon.vue'
import RequestLabel from './RequestLabel.vue'
import { isDate } from './date'
import { models } from './models'
import { PHONE_RULE, typePhone } from './phone'
import { NICK_ERROR, NICK_RULE } from './telegram'
const props = defineProps<{
  services: Record<string, string>
  heard: Record<string, string>
  policy: string
  started: string
  uuid: string
  /** Почта вошедшего клиента. */
  account: string | null
  today: string
  stand: boolean
  limits: { files: number; mb: number }
}>()
const params = new URLSearchParams(location.search)
/** Путь и модель, выбранные на главной. */
const preset = (key: string) => params.get(key) ?? ''
const utm = Object.fromEntries(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']
  .map(key => [key, (params.get(key) ?? '').slice(0, 150)]))
const form = useForm({
  service: Object.keys(props.services).includes(preset('service')) ? preset('service') : '', customer: '', phone: '', email: '', garment: preset('garment').slice(0, 150), desired_date: '', wishes: '', reference_url: '',
  heard_from: '', telegram: '', no_telegram: false, consent_pd: false, consent_marketing: false, files: [] as File[],
  uuid: props.uuid, started: props.started, website: '', ...utm,
})
/** Что входит в услугу. Названия услуг приходят с сервера. */
const hints: Record<string, string> = {
  pattern: 'Модель из коллекции по вашим меркам, можно с правками',
  custom: 'Своя идея: по эскизу, фото или ссылке',
  repair: 'Ушить, укоротить, заменить молнию или подкладку',
}
const errors: Partial<Record<keyof typeof form.errors, string>> = {
  service: 'Выберите услугу', garment: 'Опишите изделие', customer: 'Укажите имя', phone: 'Нужен российский номер: +7 и ещё 10 цифр',
  email: 'Проверьте почту', telegram: NICK_ERROR, desired_date: 'Проверьте дату: нужны день, месяц и год, например 01.06.2031',
  reference_url: 'Нужна ссылка, начинающаяся с https://', consent_pd: 'Без согласия мы не сможем принять заявку',
}
const repair = computed(() => form.service === 'repair')
const types: Record<string, string> = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'application/pdf': 'PDF' }
const notice = ref('')

/** Файлы из выбора, перетаскивания и буфера обмена: тип, размер и число проверяются сразу. */
const previews = ref<string[]>([])
const over = ref(false)
function add(list: FileList | File[] | null | undefined) {
  notice.value = ''
  for (const file of Array.from(list ?? [])) {
    if (!types[file.type]) notice.value = `«${file.name}»: подходят только JPG, PNG, WebP и PDF`
    else if (file.size > props.limits.mb * 1024 * 1024) notice.value = `«${file.name}» больше ${props.limits.mb} МБ`
    else if (form.files.length >= props.limits.files) notice.value = `Можно приложить не больше ${props.limits.files} файлов`
    else {
      form.files.push(file)
      previews.value.push(file.type === 'application/pdf' ? '' : URL.createObjectURL(file))
    }
  }
}
function remove(index: number) {
  form.files.splice(index, 1)
  URL.revokeObjectURL(previews.value.splice(index, 1)[0])
  notice.value = ''
}
onBeforeUnmount(() => previews.value.forEach(url => URL.revokeObjectURL(url)))
const picker = ref<HTMLInputElement>()
function pick(event: Event) {
  add((event.target as HTMLInputElement).files)
  picker.value!.value = ''
}
function drop(event: DragEvent) {
  over.value = false
  add(event.dataTransfer?.files)
}
const fileError = computed(() => Object.entries(form.errors).find(([key]) => key.startsWith('files'))?.[1])

function phone(event: Event) {
  form.phone = typePhone(event.target as HTMLInputElement, form.phone, (event as InputEvent).inputType)
}
/** Неполный номер виден сразу после ухода из поля. Пустое поле проверит отправка, вместе с остальными. */
function checkPhone() {
  const ok = !form.phone || PHONE_RULE.test(form.phone)
  if (!ok) form.setError('phone', errors.phone!)
  return ok
}
/** Вошедшего про отметку «нет Telegram» не спрашиваем, ник он может указать всегда. */
const asksNick = computed(() => signed.value || !form.no_telegram)
function checkNick() {
  const nick = form.telegram.trim(), ok = !asksNick.value || !nick || NICK_RULE.test(nick)
  if (!ok) form.setError('telegram', NICK_ERROR)
  return ok
}
function checkDate() {
  const day = form.desired_date, ok = !day || (isDate(day) && day >= props.today)
  if (!ok) form.setError('desired_date', errors.desired_date!)
  return ok
}
// Ошибка у поля исчезает, как только его поправили.
for (const key of Object.keys(errors) as (keyof typeof errors)[]) watch(() => (form.data() as Record<string, unknown>)[key], () => form.clearErrors(key))

const root = ref<HTMLFormElement>()
async function focusError() {
  await nextTick()
  root.value?.querySelector<HTMLElement>('[aria-invalid=true], .notice')?.focus()
}

/** Клиент вошёл в кабинет, и заявка идёт на его почту: её берёт из сессии сервер, отметку про Telegram — из прошлых ответов. */
const other = ref(false)
const signed = computed(() => props.account !== null && !other.value)
/** Вход сменился, пока форму заполняли: заявка не ушла, почту нужно проверить. */
const changed = ref('')
watch(() => props.account, (now, before) => {
  // Почту в форме указали сами, вход на неё не влияет.
  if (!before || other.value) return void (other.value = true)
  changed.value = now ? 'Теперь вы в кабинете с другой почтой' : 'Вход в кабинет закончился'
  if (!now) form.email = before
})

/** Идёт отправка, включая ожидание и продление страницы. */
const busy = ref(false)
/** Раньше этого времени сервер примет отправку за бота, см. RequestController::MIN_SECONDS. */
let ready = 0
function renew() {
  form.started = props.started
  ready = Date.now() + 3500
}
let retried = false
async function send(again = false) {
  if (busy.value) return
  if ([checkDate(), checkPhone(), checkNick()].includes(false)) return focusError()
  busy.value = true
  retried = again
  await new Promise(resolve => setTimeout(resolve, Math.max(0, ready - Date.now())))
  form.transform(data => signed.value ? { ...data, account: props.account, email: '', no_telegram: false } : data)
    .post('/atelier/zayavka', {
      forceFormData: true,
      onBefore: () => { changed.value = '' },
      async onError(failed) {
        await nextTick()
        if ('started' in failed) renew()
        focusError()
      },
      onFinish: () => { if (!expired) busy.value = false },
    })
}
/** Сессия истекла: вместо страницы ошибки получаем новую и отправляем ещё раз. Если вместе с ней закончился вход, сначала спросим почту. */
let expired = false
async function recover() {
  expired = true
  const from = signed.value ? props.account : null
  const ok = await new Promise<boolean>(resolve => router.reload({
    only: ['account', 'started', 'today'], onSuccess: () => resolve(true), onFinish: () => resolve(false),
  }))
  await nextTick()
  expired = busy.value = false
  if (!ok) return
  renew()
  if (from && props.account !== from) focusError()
  else send(true)
}
onBeforeUnmount(router.on('invalid', event => {
  if (event.detail.response.status !== 419 || retried) return
  event.preventDefault()
  recover()
}))
</script>

<template>
  <ClientShell :stand="stand">
    <main class="req" @paste="add($event.clipboardData?.files)">
      <div class="req-main">
        <h1>Заявка в ателье</h1>
        <p class="sub">Расскажите, что хотите сшить или поправить. Мы позвоним, чтобы обсудить
          детали, сроки и стоимость.</p>
        <form ref="root" novalidate @submit.prevent="send()">
          <fieldset :aria-describedby="form.errors.service ? 'e-service' : undefined">
            <legend>Что нужно сделать</legend>
            <label v-for="(title, key) in services" :key="key" class="choice">
              <input v-model="form.service" type="radio" name="service" :value="key" :aria-invalid="!!form.errors.service" required>
              <span><b>{{ title }}</b>{{ hints[key] }}</span>
            </label>
            <FieldError v-if="form.errors.service" id="e-service">{{ errors.service }}</FieldError>
          </fieldset>
          <div class="field">
            <label for="garment">{{ repair ? 'Вещь' : 'Изделие' }}</label>
            <input id="garment" v-model="form.garment" class="input" maxlength="150" list="models" required
              :placeholder="repair ? 'Например, брюки или пальто' : 'Например, жакет с пелериной'"
              :aria-invalid="!!form.errors.garment" aria-describedby="e-garment">
            <datalist id="models"><option v-for="[name] in models" :key="name" :value="name" /></datalist>
            <FieldError v-if="form.errors.garment" id="e-garment">{{ errors.garment }}</FieldError>
          </div>
          <div class="field">
            <label for="customer">Имя и фамилия</label>
            <input id="customer" v-model="form.customer" class="input" autocomplete="name" maxlength="120" required
              :aria-invalid="!!form.errors.customer" aria-describedby="e-customer">
            <FieldError v-if="form.errors.customer" id="e-customer">{{ errors.customer }}</FieldError>
          </div>
          <p v-if="changed" class="notice alert" role="alert" tabindex="-1"><Icon name="alert" /><span>{{ changed }}, и заявка пока не отправлена.
            Всё, что вы заполнили, осталось в форме. Проверьте почту{{ account ? '' : ' и отметку про Telegram' }} и нажмите «Отправить заявку» ещё раз.</span></p>
          <div class="pair">
            <div class="field">
              <label for="phone">Телефон</label>
              <input id="phone" :value="form.phone" class="input" type="tel" autocomplete="tel" inputmode="tel" required
                placeholder="+7 900 000-00-00" :aria-invalid="!!form.errors.phone" aria-describedby="e-phone" @input="phone" @blur="checkPhone">
              <FieldError v-if="form.errors.phone" id="e-phone">{{ errors.phone }}</FieldError>
            </div>
            <div v-if="signed" class="field">
              <span class="lbl">Заявка оформится на почту</span>
              <span class="account">{{ account }}</span>
              <button type="button" class="link" @click="other = true">Указать другую почту</button>
            </div>
            <div v-else class="field">
              <label for="email">Почта</label>
              <input id="email" v-model="form.email" class="input" type="email" autocomplete="email" required
                :aria-invalid="!!form.errors.email" aria-describedby="e-email h-email">
              <FieldError v-if="form.errors.email" id="e-email">{{ errors.email }}</FieldError>
              <span id="h-email" class="hint">По ней вы войдёте в кабинет и увидите заявку, заказ и примерки</span>
              <button v-if="account" type="button" class="link" @click="other = false">Оформить на {{ account }}</button>
            </div>
          </div>
          <div class="checks">
            <div class="field">
              <label for="telegram">Ник в Telegram <span class="opt">— необязательно</span></label>
              <input id="telegram" v-model="form.telegram" class="input" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="200"
                placeholder="@nick" :disabled="!asksNick" :aria-invalid="!!form.errors.telegram" aria-describedby="e-telegram">
              <FieldError v-if="form.errors.telegram" id="e-telegram">{{ errors.telegram }}</FieldError>
            </div>
            <label v-if="!signed" class="check">
              <input v-model="form.no_telegram" type="checkbox" @change="form.clearErrors('telegram')">
              <span>У меня нет Telegram или неудобно получать в нём сообщения. О заказе мы в любом случае пишем на почту</span>
            </label>
          </div>
          <div class="field">
            <label for="wishes">Пожелания <span class="opt">— необязательно</span></label>
            <textarea id="wishes" v-model="form.wishes" class="textarea" rows="4" maxlength="2000"
              :placeholder="repair ? 'Что сделать: укоротить на 3 см, ушить в талии, заменить молнию' : 'Повод, длина, посадка, ткань — всё, что важно'"></textarea>
          </div>
          <div class="pair">
            <div class="field">
              <label for="date">Когда нужно изделие <span class="opt">— необязательно</span></label>
              <DateField id="date" v-model="form.desired_date" :min="today" :invalid="!!form.errors.desired_date" describedby="e-date" @done="checkDate" />
              <FieldError v-if="form.errors.desired_date" id="e-date">{{ isDate(form.desired_date) ? 'Выберите дату не раньше сегодняшней' : errors.desired_date }}</FieldError>
            </div>
            <div class="field">
              <label for="link">Ссылка на пример <span class="opt">— необязательно</span></label>
              <input id="link" v-model="form.reference_url" class="input" type="url" inputmode="url" placeholder="https://"
                :aria-invalid="!!form.errors.reference_url" aria-describedby="e-link">
              <FieldError v-if="form.errors.reference_url" id="e-link">{{ errors.reference_url }}</FieldError>
            </div>
          </div>
          <div class="field">
            <span class="lbl">{{ repair ? 'Фото вещи' : 'Фото или эскизы' }} <span class="opt">— необязательно</span></span>
            <div class="drop" :class="{ over }" @dragover.prevent="over = true" @dragleave="over = false" @drop.prevent="drop">
              <button type="button" class="btn ghost sm" :disabled="form.files.length >= limits.files" @click="picker?.click()">
                <Icon name="clip" /> Выбрать файлы</button>
              <p>Или перетащите сюда, или вставьте картинку из буфера обмена. До {{ limits.files }} файлов JPG, PNG, WebP
                или PDF, по {{ limits.mb }} МБ.</p>
              <input ref="picker" type="file" multiple hidden accept=".jpg,.jpeg,.png,.webp,.pdf" aria-label="Фото или эскизы" @change="pick">
            </div>
            <FieldError v-if="notice || fileError">{{ notice || 'Проверьте файлы: тип и размер' }}</FieldError>
            <ul v-if="form.files.length" class="thumbs">
              <li v-for="(file, index) in form.files" :key="index">
                <img v-if="previews[index]" :src="previews[index]" :alt="file.name">
                <span v-else class="pdf">PDF<br>{{ file.name }}</span>
                <button type="button" :aria-label="'Убрать ' + file.name" @click="remove(index)"><Icon name="close" small /></button>
              </li>
            </ul>
          </div>
          <div class="field">
            <label for="heard">Откуда вы о нас узнали <span class="opt">— необязательно</span></label>
            <select id="heard" v-model="form.heard_from" class="select">
              <option value="">Не указывать</option>
              <option v-for="(title, key) in heard" :key="key" :value="key">{{ title }}</option>
            </select>
          </div>
          <div class="checks">
            <label class="check">
              <input v-model="form.consent_pd" type="checkbox" required :aria-invalid="!!form.errors.consent_pd" aria-describedby="e-consent">
              <span>Даю согласие на обработку моих персональных данных, фото и описания изделия, чтобы ателье
                VOVSUDA рассмотрело заявку и выполнило заказ, в соответствии с
                <a :href="policy" target="_blank" rel="noopener">политикой обработки персональных данных</a></span>
            </label>
            <FieldError v-if="form.errors.consent_pd" id="e-consent">{{ errors.consent_pd }}</FieldError>
            <label class="check">
              <input v-model="form.consent_marketing" type="checkbox">
              <span>Хочу получать новости и предложения VOVSUDA. Это необязательно, на заявку не влияет</span>
            </label>
          </div>
          <label class="trap" aria-hidden="true">Сайт<input v-model="form.website" tabindex="-1" autocomplete="off"></label>
          <FieldError v-if="form.errors.started">{{ form.errors.started }}</FieldError>
          <progress v-if="form.progress" :value="form.progress.percentage" max="100" aria-label="Отправка файлов"></progress>
          <div><button class="btn" :class="{ loading: busy }" :disabled="busy">Отправить заявку</button></div>
        </form>
      </div>
      <RequestLabel :service="services[form.service]" :repair="repair" :garment="form.garment" :customer="form.customer"
        :date="isDate(form.desired_date) ? form.desired_date : null" :files="form.files.length" :link="!!form.reference_url">
        Ярлык заполняется по мере ввода. После отправки заявка сразу появится в «Моих заказах».
      </RequestLabel>
    </main>
  </ClientShell>
</template>
