<script setup lang="ts">
import { useForm } from '@inertiajs/vue3'
import { journalAt, type Notice } from './format'

defineProps<{ notices: Notice[] }>()
const retry = useForm({})
const titles = { sent: 'отправлено', sending: 'отправляется', pending: 'повторим сами', failed: 'не отправлено', skipped: 'не отправлялось' }
</script>

<template>
  <ol v-if="notices.length" class="hist" aria-label="Письма клиенту">
    <li v-for="notice in notices" :key="notice.id">
      <time :datetime="notice.at">{{ journalAt(notice.at) }}</time>
      <span>{{ notice.title }} · {{ titles[notice.state] }}<template v-if="notice.to"> · {{ notice.to }}</template>
        <span v-if="notice.error" class="reason" :class="{ bad: notice.state !== 'skipped' }"
          :role="notice.state === 'skipped' ? undefined : 'alert'">{{ notice.error }}</span>
        <button v-if="notice.error && notice.state !== 'skipped'" type="button" class="link" :disabled="retry.processing"
          @click="retry.post('/atelier/notices/' + notice.id + '/retry', { preserveScroll: true })">Повторить</button>
      </span>
    </li>
  </ol>
  <p v-else class="muted">Писем ещё не было.</p>
</template>
