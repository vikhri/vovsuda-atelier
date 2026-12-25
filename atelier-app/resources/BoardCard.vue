<script setup lang="ts">
import { Link } from '@inertiajs/vue3'
import Icon from './Icon.vue'
import RequestMenu from './RequestMenu.vue'
import StageSelect from './StageSelect.vue'
import { moving } from './move'
import { DONE, type Card } from './queue'
import type { Titles } from './format'
/** Маленькая карточка: изделие, клиент, срок, один важный статус и стадия. Остальное — внутри. */
defineProps<{ card: Card; titles: Titles; open: boolean }>()
</script>

<template>
  <article class="bcard" :data-card="card.key" :data-place="card.place"
    :class="{ past: card.old || card.place === DONE, urgent: card.status?.alert, open, busy: moving === card.key }">
    <Link class="bc-title" :href="card.url" preserve-state preserve-scroll draggable="false" :aria-current="open ? 'true' : undefined">{{ card.title }}</Link>
    <p class="bc-line"><span class="bc-who">{{ card.who }}<span class="bc-no">{{ card.no }}</span></span>
      <span v-if="card.due" class="bc-due" :class="card.tone">{{ card.due }}</span></p>
    <p v-if="card.status" class="bc-status" :class="{ alert: card.status.alert }"><Icon :name="card.status.icon" small />{{ card.status.text }}</p>
    <p v-if="card.unprepaid" class="bc-status soon"><Icon name="ruble" small />Предоплата не получена</p>
    <StageSelect v-if="card.order" :order="card.order" :titles="titles" />
    <RequestMenu v-else-if="card.request" :request="card.request" />
  </article>
</template>
