<script setup lang="ts">
import { computed } from 'vue'
import Crm from './Crm.vue'
import Fold from './Fold.vue'
import Notices from './Notices.vue'
import { CRM_STATE, type Order, type Titles } from './format'
import { problems } from './step'
import { story } from './story'
/** Свёрнутое в заказе: история, письма и RetailCRM. */
const props = defineProps<{ order: Order; titles: Titles }>()
const past = computed(() => story(props.order, props.titles))
const trouble = (block: string) => problems(props.order).some(p => p.block === block)
</script>

<template>
  <div class="folds">
    <Fold v-if="past.length" id="story" title="История" :hint="'последнее: ' + past[0].time">
      <ol class="hist">
        <li v-for="(entry, index) in past" :key="index">
          <time :datetime="entry.at">{{ entry.time }}</time>
          <span>{{ entry.text }}<small>{{ entry.author }}</small></span>
        </li>
      </ol>
    </Fold>
    <template v-if="past.length || !order.talk">
      <Fold v-if="order.notices" id="letters" title="Письма клиенту" :hint="order.notices.length ? 'всего ' + order.notices.length : 'ещё не было'" :alert="trouble('letters')">
        <Notices :notices="order.notices" /></Fold>
      <Fold v-if="order.crm" id="crm" title="RetailCRM" :hint="CRM_STATE[order.crm.state].toLowerCase()" :alert="trouble('crm')"><Crm :id="order.id" :crm="order.crm" /></Fold>
    </template>
  </div>
</template>
