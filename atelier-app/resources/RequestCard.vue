<script setup lang="ts">
import { computed } from 'vue'
import Blk from './Blk.vue'
import CardHead from './CardHead.vue'
import Files from './Files.vue'
import Icon from './Icon.vue'
import NoteBlock from './NoteBlock.vue'
import RequestFolds from './RequestFolds.vue'
import StageSelect from './StageSelect.vue'
import { day, tel, type OrderRequest, type Titles } from './format'
import { nickUrl } from './telegram'

const props = defineProps<{ request: OrderRequest; titles: Titles; heard: Record<string, string> }>()
/** Новая заявка, какой её прислал клиент. Дальше с ней работают на согласовании: TalkCard.vue. */
const failed = computed(() => props.request.notices.some(n => n.state === 'failed'))
const url = '/atelier/requests/' + props.request.id + '/notes'
</script>

<template>
  <CardHead :title="request.garment" :who="request.customer" :no="'заявка № ' + request.id"
    :due="request.due ? 'Нужно к ' + day(request.due) : 'Срок не указан'" />
  <div v-if="failed" class="wrongs">
    <p class="notice alert"><Icon name="alert" />Письмо не отправлено</p>
  </div>
  <Blk id="stage" now>
    <StageSelect :request="request" :titles="titles" />
    <p class="nowbox-title">Позвоните клиенту</p>
  </Blk>
  <div class="grid2">
    <div class="stack"><Blk id="task">
      <dl class="kv"><dt>Услуга</dt><dd>{{ titles.services[request.service] ?? request.service }}</dd></dl>
      <h4>Пожелания клиента</h4>
      <p :class="request.wishes ? 'pre note' : 'muted'">{{ request.wishes || 'Без пожеланий.' }}</p>
      <template v-if="request.reference_url || request.files.length">
        <h4>Пример и файлы</h4>
        <p v-if="request.reference_url"><a :href="request.reference_url" target="_blank" rel="noopener noreferrer nofollow">{{ request.reference_url }}</a></p>
        <Files :files="request.files" />
      </template>
    </Blk>
      <NoteBlock field="notes" :text="request.notes ?? request.wishes" :url="url" />
      <NoteBlock field="admin_notes" :text="request.admin_notes" :url="url" />
    </div>
    <Blk id="client">
      <dl class="kv">
        <dt>Имя</dt><dd>{{ request.customer }}</dd>
        <dt>Телефон</dt><dd><a :href="tel(request.phone)">{{ request.phone }}</a></dd>
        <template v-if="request.email"><dt>Почта</dt><dd><a :href="'mailto:' + request.email">{{ request.email }}</a></dd></template>
        <dt>Telegram</dt><dd><a v-if="request.telegram" :href="nickUrl(request.telegram)" target="_blank" rel="noopener noreferrer">@{{ request.telegram }}</a>
          <template v-else>{{ request.no_telegram ? 'нет или неудобно' : 'можно писать' }}</template></dd>
      </dl>
    </Blk>
  </div>
  <RequestFolds :request="request" :heard="heard" />
</template>
