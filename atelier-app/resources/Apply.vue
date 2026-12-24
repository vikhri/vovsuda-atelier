<script setup lang="ts">
import { computed, ref } from 'vue'
import { useForm } from '@inertiajs/vue3'
const props = defineProps<{
  services: Record<string, string>
  heard: Record<string, string>
  policy: string
  started: string
  uuid: string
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
  heard_from: '', no_telegram: false, consent_pd: false, consent_marketing: false, files: [] as File[],
  uuid: props.uuid, started: props.started, website: '', ...utm,
})
const types: Record<string, string> = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'application/pdf': 'PDF' }
const notice = ref('')
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
/** Файлы из выбора, перетаскивания и буфера обмена: тип, размер и число проверяются сразу. */
function add(list: FileList | File[] | null | undefined) {
  notice.value = ''
  for (const file of Array.from(list ?? [])) {
    if (!types[file.type]) notice.value = `«${file.name}»: подходят только JPG, PNG, WebP и PDF`
    else if (file.size > props.limits.mb * 1024 * 1024) notice.value = `«${file.name}» больше ${props.limits.mb} МБ`
    else if (form.files.length >= props.limits.files) notice.value = `Можно приложить не больше ${props.limits.files} файлов`
    else form.files.push(file)
  }
}
const picker = ref<HTMLInputElement>()
function pick(event: Event) {
  add((event.target as HTMLInputElement).files)
  picker.value!.value = ''
}
const size = (bytes: number) => bytes < 1048576 ? Math.ceil(bytes / 1024) + ' КБ' : (bytes / 1048576).toFixed(1) + ' МБ'
const fileError = computed(() => Object.entries(form.errors).find(([key]) => key.startsWith('files'))?.[1])
function send() {
  form.post('/atelier/zayavka', { forceFormData: true })
}
</script>

<template>
  <div class="old">
    <main class="apply" @paste="add($event.clipboardData?.files)">
      <div class="brand">VOVSUDA</div>
      <small>Ателье</small>
      <h1>Заявка на пошив или ремонт</h1>
      <p>Расскажите, что хотите сшить или поправить. Мы позвоним, чтобы договориться о консультации, и на ней
        обсудим модель, сроки и стоимость.</p>
      <form novalidate @submit.prevent="send">
        <label>Что нужно сделать
          <select v-model="form.service" required>
            <option value="" disabled>Выберите услугу</option>
            <option v-for="(title, key) in services" :key="key" :value="key">{{ title }}</option>
          </select>
          <span v-if="form.errors.service" role="alert">Выберите услугу</span>
        </label>
        <label>Изделие
          <input v-model="form.garment" maxlength="150" placeholder="Например, платье на выпускной" required>
          <span v-if="form.errors.garment" role="alert">Опишите изделие</span>
        </label>
        <label>Имя и фамилия
          <input v-model="form.customer" autocomplete="name" maxlength="120" required>
          <span v-if="form.errors.customer" role="alert">Укажите имя</span>
        </label>
        <label>Телефон
          <input v-model="form.phone" type="tel" autocomplete="tel" inputmode="tel" required>
          <span v-if="form.errors.phone" role="alert">Проверьте номер телефона</span>
        </label>
        <label>Почта
          <input v-model="form.email" type="email" autocomplete="email" required>
          <span class="hint">По ней вы войдёте в кабинет и увидите заказ и примерки</span>
          <span v-if="form.errors.email" role="alert">Проверьте почту</span>
        </label>
        <label>Когда нужно изделие
          <input v-model="form.desired_date" type="date" :min="today">
          <span v-if="form.errors.desired_date" role="alert">Выберите дату не раньше сегодняшней</span>
        </label>
        <label>Пожелания
          <textarea v-model="form.wishes" rows="4" maxlength="2000" placeholder="Фасон, ткань, повод, что поправить"></textarea>
        </label>
        <label>Ссылка на пример
          <input v-model="form.reference_url" type="url" inputmode="url" placeholder="https://">
          <span v-if="form.errors.reference_url" role="alert">Нужна ссылка, начинающаяся с https://</span>
        </label>
        <div class="drop" @dragover.prevent @drop.prevent="add($event.dataTransfer?.files)">
          <label>Фото или эскизы
            <input ref="picker" type="file" multiple accept=".jpg,.jpeg,.png,.webp,.pdf" @change="pick">
          </label>
          <p>До {{ limits.files }} файлов JPG, PNG, WebP или PDF, по {{ limits.mb }} МБ. Можно перетащить сюда
            или вставить из буфера обмена.</p>
          <ul v-if="form.files.length">
            <li v-for="(file, index) in form.files" :key="index">
              <span>{{ file.name }} · {{ size(file.size) }}</span>
              <button type="button" class="link" @click="form.files.splice(index, 1)">Убрать</button>
            </li>
          </ul>
          <span v-if="notice || fileError" role="alert">{{ notice || 'Проверьте файлы: тип и размер' }}</span>
        </div>
        <label>Откуда вы о нас узнали
          <select v-model="form.heard_from">
            <option value="">Не указывать</option>
            <option v-for="(title, key) in heard" :key="key" :value="key">{{ title }}</option>
          </select>
        </label>
        <label class="choice">
          <input v-model="form.no_telegram" type="checkbox">
          <span>У меня нет Telegram или неудобно получать в нём сообщения. О заказе мы в любом случае пишем на почту</span>
        </label>
        <label class="trap" aria-hidden="true">Сайт<input v-model="form.website" tabindex="-1" autocomplete="off"></label>
        <label class="choice">
          <input v-model="form.consent_pd" type="checkbox" required>
          <span>Даю согласие на обработку моих персональных данных, фото и описания изделия, чтобы ателье
            VOVSUDA рассмотрело заявку и выполнило заказ, в соответствии с
            <a :href="policy" target="_blank" rel="noopener">политикой обработки персональных данных</a></span>
        </label>
        <span v-if="form.errors.consent_pd" role="alert">Без согласия мы не сможем принять заявку</span>
        <label class="choice">
          <input v-model="form.consent_marketing" type="checkbox">
          <span>Хочу получать новости и предложения VOVSUDA. Это необязательно, на заявку не влияет</span>
        </label>
        <span v-if="form.errors.started" role="alert">{{ form.errors.started }}</span>
        <progress v-if="form.progress" :value="form.progress.percentage" max="100"></progress>
        <button :disabled="form.processing">Отправить заявку</button>
      </form>
      <p class="history">{{ stand ? 'Закрытый стенд' : 'Локальная версия' }} · Только вымышленные данные</p>
    </main>
  </div>
</template>
