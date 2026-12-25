<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import Blk from './Blk.vue'
import FieldError from './FieldError.vue'
import Files from './Files.vue'
import Icon from './Icon.vue'
import { beat } from './bell'
import { PHOTOS, unsent, useFiles } from './files'
import { journalAt, type Message } from './format'

/** «Заметки и фото»: лента администратора и мастера. Запрашивается отдельно от карточки и сама обновляется, пока её видно. */
const props = defineProps<{ id: number; admin: boolean }>()
const EVERY = 20_000
/** Те же числа, что в App\Files. */
const LIMITS = { files: 5, mb: 10 }
const url = '/atelier/orders/' + props.id + '/messages'
const messages = ref<Message[]>([])
const error = ref('')
const text = ref('')
const files = ref<File[]>([])
const { previews, notice, add, remove, clear, pick } = useFiles(() => files.value, PHOTOS, LIMITS)
const filled = computed(() => !!text.value.trim() || files.value.length > 0)
watch(filled, now => { unsent.value = now })

/** Ключ отправки: повтор с тем же ключом не создаёт второе сообщение. Изменили текст или фото — это уже другое. */
let key = crypto.randomUUID()
watch([text, () => files.value.length], () => { key = crypto.randomUUID(); error.value = '' }, { flush: 'sync' })

const box = ref<HTMLElement>()
async function show(list: Message[], own = false) {
  messages.value = list
  // Ответ на отправку потерялся, а сообщение дошло: в поле ему делать нечего.
  if (list.some(m => m.uuid === key)) {
    text.value = ''
    clear()
    own = true
  }
  await nextTick()
  // Лента прижата к последнему сообщению (column-reverse в atelier.css): низ — это 0. Кто листает старое, остаётся на месте.
  if (own) box.value?.scrollTo(0, 0)
}

const why = (e: unknown) => {
  const status = axios.isAxiosError(e) ? e.response?.status : 0
  return !status ? 'Проверьте связь и повторите' : [401, 419].includes(status) ? 'Вход закончился. Войдите в соседней вкладке и повторите'
    : status === 404 ? 'Заказ больше недоступен' : status === 422 || status === 413 ? 'Проверьте фото: JPG, PNG или WebP, до 10 МБ' : 'Повторите чуть позже'
}
const busy = ref(false)
const progress = ref(0)
/** Ответ, который обогнали отправка или удаление, уже устарел. */
let turn = 0
const stale = ref('')
async function load() {
  if (busy.value || document.visibilityState !== 'visible') return
  const mine = ++turn
  try {
    const { data } = await axios.get(url)
    if (mine !== turn) return
    stale.value = ''
    show(data.messages)
  } catch (e) {
    if (mine !== turn) return
    // Связь пропала ненадолго: показанное остаётся, следующий запрос будет сам. Об остальном говорим сразу.
    if (axios.isAxiosError(e) && e.response || !messages.value.length) stale.value = 'Заметки не загрузились. ' + why(e)
  }
}
async function act(what: string, request: () => Promise<{ data: { messages: Message[] } }>, own = false) {
  if (busy.value) return
  busy.value = true
  turn++
  error.value = ''
  try {
    show((await request()).data.messages, own)
  } catch (e) {
    error.value = what + ' ' + why(e)
  }
  busy.value = false
  progress.value = 0
}
const send = () => filled.value && act('Не отправилось.', () => axios.postForm(url, { uuid: key, text: text.value, 'files[]': files.value },
  { onUploadProgress: e => { progress.value = files.value.length ? Math.round((e.progress ?? 0) * 100) : 0 } }), true)
const erase = (message: Message) => confirm('Удалить сообщение? Вернуть его не получится.')
  && act('Не удалилось.', () => axios.post(`${url}/${message.id}/delete`))

const picker = ref<HTMLInputElement>()
const camera = ref<HTMLInputElement>()
/** На телефоне выбор файлов не всегда предлагает камеру, поэтому она отдельной кнопкой. */
const touch = matchMedia('(pointer:coarse)').matches
const accept = Object.keys(PHOTOS).join()

/** Сигнал прозвучал — сообщение, если оно об этом заказе, сразу в ленте. */
watch(beat, now => { if (now?.news) load() })
let timer = 0
onMounted(() => {
  load()
  timer = window.setInterval(load, EVERY)
  document.addEventListener('visibilitychange', load)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', load)
  unsent.value = false
})
</script>

<template>
  <Blk id="feed">
    <FieldError v-if="stale">{{ stale }}</FieldError>
    <div v-if="messages.length" ref="box" class="feed" role="log" aria-label="Сообщения" tabindex="0">
      <ol>
        <li v-for="message in messages" :key="message.id" :class="{ mine: message.mine }">
          <div class="feed-who">
            <p><b>{{ message.author }}</b> <time :datetime="message.created_at.replace(' ', 'T') + 'Z'">{{ journalAt(message.created_at) }}</time></p>
            <button v-if="message.mine && !message.deleted" type="button" class="link" :disabled="busy" @click="erase(message)">Удалить</button>
          </div>
          <p v-if="message.deleted" class="muted">Сообщение удалено</p>
          <p v-if="message.text" class="pre">{{ message.text }}</p>
          <Files :files="message.files" />
        </li>
      </ol>
    </div>
    <form class="say" @submit.prevent="send" @input.stop @paste="add($event.clipboardData?.files)">
      <div class="field">
        <label for="feed-text">Сообщение <span v-if="admin" class="opt">— мастер видит всё, суммы не пишите</span></label>
        <textarea id="feed-text" v-model="text" class="textarea" rows="2" maxlength="2000" :readonly="busy"></textarea>
      </div>
      <ul v-if="files.length" class="thumbs">
        <li v-for="(file, index) in files" :key="previews[index]">
          <img :src="previews[index]" :alt="file.name">
          <button type="button" :aria-label="'Убрать ' + file.name" :disabled="busy" @click="remove(index)"><Icon name="close" small /></button>
        </li>
      </ul>
      <FieldError v-if="notice || error">{{ notice || error }}</FieldError>
      <progress v-if="busy && progress" :value="progress" max="100" aria-label="Отправка фото"></progress>
      <div class="acts">
        <button type="button" class="btn ghost sm" :disabled="busy" @click="picker?.click()"><Icon name="clip" small />Фото</button>
        <button v-if="touch" type="button" class="btn ghost sm" :disabled="busy" @click="camera?.click()"><Icon name="camera" small />Снять</button>
        <button type="submit" class="btn ghost sm" :disabled="busy || !filled">Отправить</button>
      </div>
      <input ref="picker" type="file" multiple hidden :accept="accept" aria-label="Фото к сообщению" @change="pick">
      <input v-if="touch" ref="camera" type="file" capture="environment" hidden :accept="accept" aria-label="Снимок с камеры" @change="pick">
    </form>
  </Blk>
</template>
