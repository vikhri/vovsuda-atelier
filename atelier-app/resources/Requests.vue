<script setup lang="ts">
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Files from './Files.vue'
import Notices from './Notices.vue'
import { changedAt, type OrderRequest } from './format'
const props = defineProps<{
  requests: OrderRequest[]
  services: Record<string, string>
  heard: Record<string, string>
}>()
const emit = defineEmits<{ accept: [request: OrderRequest] }>()
const fresh = computed(() => props.requests.filter(r => r.status === 'new'))
const closed = computed(() => props.requests.filter(r => r.status === 'closed'))
const change = useForm({ from: '', to: '' })
function move(request: OrderRequest, to: 'new' | 'closed') {
  change.from = request.status
  change.to = to
  change.post('/atelier/requests/' + request.id + '/status', { preserveScroll: true })
}
const date = (value: string) => new Date(value + 'T00:00:00').toLocaleDateString('ru', { day: 'numeric', month: 'short', year: 'numeric' })
const source = (r: OrderRequest) => [r.heard_from ? props.heard[r.heard_from] : '',
  ...Object.entries(r.utm).map(([key, value]) => `utm_${key}=${value}`)].filter(Boolean).join(' · ')
</script>

<template>
  <section v-if="requests.length" class="requests" aria-label="Заявки с формы">
    <div class="row"><h2>Новые заявки · {{ fresh.length }}</h2></div>
    <p v-if="change.hasErrors" role="alert">{{ Object.values(change.errors)[0] || 'Обновите очередь и повторите' }}</p>
    <template v-for="group in [fresh, closed]" :key="group === fresh ? 'new' : 'closed'">
      <p v-if="group === closed && closed.length" class="meta">Закрытые без заказа · {{ closed.length }}</p>
      <details v-for="request in group" :key="request.id" class="request">
        <summary>
          <span>Заявка № {{ request.id }} · <span class="tag">{{ request.status === 'new' ? 'Новая' : 'Закрыта' }}</span></span>
          <time :datetime="request.created_at">{{ changedAt(request.created_at) }}</time>
          <strong>{{ request.garment }}</strong>
          <span>{{ request.customer }} · {{ services[request.service] ?? request.service }}</span>
        </summary>
        <a :href="'tel:' + request.phone.replace(/[^+0-9]/g, '')">{{ request.phone }}</a>
        <p v-if="request.email"><a :href="'mailto:' + request.email">{{ request.email }}</a></p>
        <p>{{ request.desired_date ? 'Нужно к ' + date(request.desired_date) : 'Срок не указан' }}</p>
        <p class="notes">{{ request.wishes || 'Без пожеланий' }}</p>
        <p v-if="request.reference_url">Пример:
          <a :href="request.reference_url" target="_blank" rel="noopener noreferrer nofollow">{{ request.reference_url }}</a></p>
        <Files :files="request.files" />
        <p class="history">
          Источник: {{ source(request) || 'не указан' }}<br>
          Согласие на обработку ПДн {{ changedAt(request.consent_pd_at) }} ({{ request.consent_pd_version }}) ·
          рассылка: {{ request.consent_marketing_at ? 'да, ' + changedAt(request.consent_marketing_at) : 'нет' }}<br>
          Telegram: {{ request.no_telegram ? 'нет или неудобно' : 'можно писать' }}
        </p>
        <Notices :notices="request.notices" />
        <div class="moves">
          <template v-if="request.status === 'new'">
            <button type="button" @click="emit('accept', request)">Создать заказ</button>
            <button type="button" class="outline" :disabled="change.processing" @click="move(request, 'closed')">Закрыть без заказа</button>
          </template>
          <button v-else type="button" class="outline" :disabled="change.processing" @click="move(request, 'new')">Вернуть в новые</button>
        </div>
      </details>
    </template>
  </section>
</template>
