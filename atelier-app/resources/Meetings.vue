<script setup lang="ts">
import { DECISION, meetingTitle, whenLong, type Meeting } from './format'
defineProps<{ meetings: Meeting[]; statuses: Record<string, string> }>()
/** Прежние времена встречи, если её переносили. */
const moved = (meeting: Meeting) => [...new Set(meeting.history.map(h => h.starts_at))].filter(at => at !== meeting.starts_at).map(whenLong)
</script>

<template>
  <ul v-if="meetings.length" class="meetings">
    <li v-for="meeting in [...meetings].reverse()" :key="meeting.id">
      <span>{{ meetingTitle(meeting) }} · {{ whenLong(meeting.starts_at) }}</span>
      <span class="tag" :class="{ alert: meeting.status === 'reschedule', light: ['held', 'noshow'].includes(meeting.status) }">{{ statuses[meeting.status] }}</span>
      <span v-if="moved(meeting).length" class="sub">Перенесено с: {{ moved(meeting).join(', ') }}</span>
      <span v-if="meeting.outcome" class="sub"><span class="pre">Правки: {{ meeting.outcome }}</span><br>{{ DECISION[meeting.decision!] }} · {{ meeting.outcome_author }}</span>
    </li>
  </ul>
  <p v-else class="muted">Примерок ещё не было.</p>
</template>
