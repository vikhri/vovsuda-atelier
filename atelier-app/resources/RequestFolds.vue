<script setup lang="ts">
import { computed } from 'vue'
import Fold from './Fold.vue'
import Notices from './Notices.vue'
import { changedAt, type OrderRequest } from './format'
/** Свёрнутое в заявке: письма, откуда она пришла и согласия. */
const props = defineProps<{ request: OrderRequest; heard: Record<string, string> }>()
const source = computed(() => [props.request.heard_from ? props.heard[props.request.heard_from] : '',
  ...Object.entries(props.request.utm).map(([key, value]) => `utm_${key}=${value}`)].filter(Boolean).join(' · '))
</script>

<template>
  <div class="folds">
    <Fold id="letters" title="Письма" :hint="request.notices.length ? 'всего ' + request.notices.length : 'ещё не было'" :alert="request.notices.some(n => n.state === 'failed')">
      <Notices :notices="request.notices" /></Fold>
    <Fold id="about" title="О заявке" :hint="'получена ' + changedAt(request.created_at)">
      <dl class="kv">
        <dt>Источник</dt><dd>{{ source || 'не указан' }}</dd>
        <dt>Согласие на обработку данных</dt><dd>{{ changedAt(request.consent_pd_at) }}, редакция {{ request.consent_pd_version }}</dd>
        <dt>Рассылка</dt><dd>{{ request.consent_marketing_at ? 'да, ' + changedAt(request.consent_marketing_at) : 'нет' }}</dd>
      </dl>
    </Fold>
  </div>
</template>
