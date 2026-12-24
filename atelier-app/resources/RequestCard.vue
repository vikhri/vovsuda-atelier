<script setup lang="ts">
import { Link, useForm } from '@inertiajs/vue3'
import FieldError from './FieldError.vue'
import Files from './Files.vue'
import Notices from './Notices.vue'
import { changedAt, day, tel, type OrderRequest } from './format'

const props = defineProps<{ request: OrderRequest; services: Record<string, string>; heard: Record<string, string> }>()
const change = useForm({ from: '', to: '' })
function move(to: 'new' | 'closed') {
  change.from = props.request.status
  change.to = to
  change.post('/atelier/requests/' + props.request.id + '/status', { preserveScroll: true })
}
const source = () => [props.request.heard_from ? props.heard[props.request.heard_from] : '',
  ...Object.entries(props.request.utm).map(([key, value]) => `utm_${key}=${value}`)].filter(Boolean).join(' · ')
</script>

<template>
  <div class="acard-head">
    <div>
      <h2 tabindex="-1">{{ request.customer }}</h2>
      <p class="meta">{{ request.garment }} · заявка № {{ request.id }} · {{ services[request.service] ?? request.service }}</p>
    </div>
    <span class="tag" :class="{ light: request.status !== 'new' }">{{ request.status === 'new' ? 'Новая' : 'Закрыта' }}</span>
  </div>
  <div class="step label on-taupe">
    <div>
      <p class="step-title">{{ request.status === 'new' ? 'Новая заявка — позвоните и согласуйте заказ' : 'Заявка закрыта без заказа' }}</p>
      <p class="step-meta">Получена {{ changedAt(request.created_at) }} · {{ request.phone }}</p>
    </div>
    <div class="acts">
      <template v-if="request.status === 'new'">
        <Link class="btn light" :href="'/atelier/orders/new?request=' + request.id" preserve-state preserve-scroll>Создать заказ</Link>
        <button type="button" class="btn outline-light" :disabled="change.processing" @click="move('closed')">Закрыть без заказа</button>
      </template>
      <button v-else type="button" class="btn light" :disabled="change.processing" @click="move('new')">Вернуть в новые</button>
    </div>
  </div>
  <FieldError v-if="change.hasErrors">{{ Object.values(change.errors)[0] || 'Обновите страницу и повторите' }}</FieldError>
  <div class="grid2">
    <div>
      <section class="blk">
        <h3>Клиент</h3>
        <dl class="kv">
          <dt>Телефон</dt><dd><a :href="tel(request.phone)">{{ request.phone }}</a></dd>
          <template v-if="request.email"><dt>Почта</dt><dd><a :href="'mailto:' + request.email">{{ request.email }}</a></dd></template>
          <dt>Telegram</dt><dd>{{ request.no_telegram ? 'нет или неудобно' : 'можно писать' }}</dd>
          <dt>Нужно к</dt><dd>{{ request.desired_date ? day(request.desired_date) : 'срок не указан' }}</dd>
          <dt>Источник</dt><dd>{{ source() || 'не указан' }}</dd>
        </dl>
      </section>
      <section class="blk">
        <h3>Пожелания</h3>
        <p class="pre">{{ request.wishes || 'Без пожеланий.' }}</p>
        <p v-if="request.reference_url"><a :href="request.reference_url" target="_blank" rel="noopener noreferrer nofollow">{{ request.reference_url }}</a></p>
        <Files :files="request.files" />
      </section>
    </div>
    <div>
      <section class="blk"><h3>Уведомления</h3><Notices :notices="request.notices" /></section>
      <section class="blk">
        <h3>Согласия</h3>
        <dl class="kv">
          <dt>Персональные данные</dt><dd>{{ changedAt(request.consent_pd_at) }}, редакция {{ request.consent_pd_version }}</dd>
          <dt>Рассылка</dt><dd>{{ request.consent_marketing_at ? 'да, ' + changedAt(request.consent_marketing_at) : 'нет' }}</dd>
        </dl>
      </section>
    </div>
  </div>
</template>
