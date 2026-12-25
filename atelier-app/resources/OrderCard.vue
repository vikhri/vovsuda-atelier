<script setup lang="ts">
import { computed } from 'vue'
import Blk from './Blk.vue'
import CardHead from './CardHead.vue'
import ClientEmail from './ClientEmail.vue'
import Crm from './Crm.vue'
import Files from './Files.vue'
import Fold from './Fold.vue'
import Handover from './Handover.vue'
import Icon from './Icon.vue'
import Meetings from './Meetings.vue'
import NotesForm from './NotesForm.vue'
import Notices from './Notices.vue'
import OrderFeed from './OrderFeed.vue'
import Payments from './Payments.vue'
import StageBlock from './StageBlock.vue'
import { CRM_STATE, tel, type Order, type Titles } from './format'
import { dueOf } from './queue'
import { problems, step } from './step'
import { story } from './story'

/** Карточка заказа из отдельных блоков. Действие есть только в своём блоке, закрашенная кнопка одна: её выбирает step.ts. */
const props = defineProps<{ order: Order; admin: boolean; titles: Titles }>()
const now = computed(() => step(props.order, props.titles))
const wrong = computed(() => problems(props.order))
const due = computed(() => dueOf(props.order))
const past = computed(() => story(props.order, props.titles))
const trouble = (block: string) => wrong.value.some(p => p.block === block)
</script>

<template>
  <CardHead :title="order.garment" :who="order.customer" :no="'№ ' + order.id" :due="due.due" :tone="due.tone" />
  <div v-if="wrong.length" class="wrongs">
    <p v-for="item in wrong" :key="item.text" class="notice alert"><Icon name="alert" />{{ item.text }}</p>
  </div>
  <p v-if="order.unprepaid" class="notice"><Icon name="ruble" />Предоплата не получена</p>
  <StageBlock :order="order" :titles="titles" :now="now" />
  <div class="grid2">
    <div class="stack">
      <Blk id="task">
        <dl class="kv"><dt>Услуга</dt><dd>{{ titles.services[order.service] ?? order.service }}</dd></dl>
        <NotesForm v-if="admin" :url="'/atelier/orders/' + order.id + '/notes'" :notes="order.notes" :admin-notes="order.admin_notes ?? null" />
        <template v-else>
          <h4>Комментарий мастеру</h4>
          <p :class="order.notes ? 'pre note' : 'muted'">{{ order.notes || 'Комментария нет.' }}</p>
        </template>
        <template v-if="order.reference || order.attachments.length">
          <h4>Из заявки</h4>
          <p v-if="order.reference"><a :href="order.reference" target="_blank" rel="noopener noreferrer nofollow">{{ order.reference }}</a></p>
          <Files :files="order.attachments" />
        </template>
      </Blk>
      <OrderFeed :id="order.id" :admin="admin" />
      <Meetings :order="order" :titles="titles" :now="now" />
      <Handover :order="order" :admin="admin" :titles="titles" :now="now" />
    </div>
    <div class="stack">
      <Blk id="client" :now="now.block === 'client'">
        <dl class="kv">
          <dt>Имя</dt><dd>{{ order.customer }}</dd>
          <dt>Телефон</dt><dd><a :href="tel(order.phone)">{{ order.phone }}</a></dd>
          <template v-if="admin">
            <ClientEmail :id="order.id" :email="order.email ?? null" :need="now.main === 'email'" />
            <dt>Telegram</dt><dd>{{ order.no_telegram ? 'нет или неудобно' : 'можно писать' }}</dd>
          </template>
        </dl>
      </Blk>
      <Payments v-if="order.billing" :id="order.id" :billing="order.billing" :email="order.email ?? null"
        :delivery="order.handover.method === 'delivery'" :repair="order.service === 'repair'" :now="now" />
    </div>
  </div>
  <div class="folds">
    <Fold id="story" title="История" :hint="'последнее: ' + past[0]?.time">
      <ol class="hist">
        <li v-for="(entry, index) in past" :key="index">
          <time :datetime="entry.at">{{ entry.time }}</time>
          <span>{{ entry.text }}<small>{{ entry.author }}</small></span>
        </li>
      </ol>
    </Fold>
    <Fold v-if="order.notices" id="letters" title="Письма клиенту" :hint="order.notices.length ? 'всего ' + order.notices.length : 'ещё не было'" :alert="trouble('letters')">
      <Notices :notices="order.notices" /></Fold>
    <Fold v-if="order.crm" id="crm" title="RetailCRM" :hint="CRM_STATE[order.crm.state].toLowerCase()" :alert="trouble('crm')"><Crm :id="order.id" :crm="order.crm" /></Fold>
  </div>
</template>
