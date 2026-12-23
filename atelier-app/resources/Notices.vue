<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import { changedAt, type Notice } from './format'

defineProps<{ notices: Notice[] }>()
const retry = useForm({})
const titles = { sent: 'отправлено', sending: 'отправляется', pending: 'повторим сами', failed: 'не отправлено', skipped: 'не отправлялось' }
</script>

<template>
  <ol v-if="notices.length" class="history" aria-label="Письма клиентке">
    <li v-for="notice in notices" :key="notice.id">
      <time :datetime="notice.at">{{ changedAt(notice.at) }}</time>
      {{ notice.title }} · {{ titles[notice.state] }}{{ notice.to ? ' · ' + notice.to : '' }}
      <span v-if="notice.error" :role="notice.state === 'skipped' ? undefined : 'alert'">{{ notice.error }}</span>
      <button v-if="notice.error && notice.state !== 'skipped'" type="button" class="link" :disabled="retry.processing"
        @click="retry.post('/atelier/notices/' + notice.id + '/retry', { preserveScroll: true })">Повторить</button>
    </li>
  </ol>
</template>
