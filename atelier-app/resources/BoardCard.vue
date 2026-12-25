<script setup lang="ts">
import { Link } from '@inertiajs/vue3'
import Icon from './Icon.vue'
import StageSelect from './StageSelect.vue'
import { moving } from './move'
import { DONE, itemTag, type Card } from './queue'
import { wide } from './screen'
import type { Titles } from './format'
/** Маленькая карточка: изделие, клиент, срок, один важный статус. Остальное — внутри. На доске стадию меняют перетаскиванием, на телефоне — списком. */
defineProps<{ card: Card; titles: Titles; open: boolean }>()
</script>

<template>
  <article class="bcard" :data-card="card.key" :data-place="card.place"
    :class="{ past: card.place === DONE, urgent: card.status?.alert, open, busy: moving === card.key }">
    <Link class="bc-title" :href="card.url" preserve-state preserve-scroll draggable="false" :aria-current="open ? 'true' : undefined">{{ card.title }}</Link>
    <p class="bc-line"><span class="bc-who">{{ card.who }}<span class="bc-no">{{ card.no }}</span></span>
      <span v-if="card.due" class="bc-due" :class="card.tone">{{ card.due }}</span></p>
    <p v-if="card.status" class="bc-status" :class="{ alert: card.status.alert }"><Icon :name="card.status.icon" small />{{ card.status.text }}</p>
    <p v-if="card.unprepaid" class="bc-status soon"><Icon name="ruble" small />Предоплата не получена</p>
    <StageSelect v-if="!wide" :order="card.order" :request="card.request" :titles="titles" />
    <span v-else-if="card.place === DONE" class="stage" :data-place="DONE">{{ itemTag((card.order ?? card.request)!, titles) }}</span>
  </article>
</template>
