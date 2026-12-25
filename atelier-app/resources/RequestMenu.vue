<script setup lang="ts">
import { Link } from '@inertiajs/vue3'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import { moveRequest, moving } from './move'
import { DONE, requestPlace } from './queue'
import type { OrderRequest } from './format'
/** Заявка на доске: согласование, создание заказа и закрытие. */
defineProps<{ request: OrderRequest }>()
const TITLE = { new: 'Новая заявка', talk: 'Согласование', closed: 'Закрытая заявка' }
</script>

<template>
  <Menu class="st" :data-place="request.status === 'closed' ? DONE : requestPlace(request)" title="Что сделать с заявкой"
    :disabled="moving === 'request' + request.id">
    <template #trigger>{{ TITLE[request.status] }}<Icon name="down" small /></template>
    <button v-if="request.status === 'new'" type="button" role="menuitem" class="menu-item" @click="moveRequest(request, 'talk')"><Icon name="chat" small />Взять в согласование</button>
    <template v-if="request.status !== 'closed'">
      <Link role="menuitem" class="menu-item" :href="'/atelier/orders/new?request=' + request.id" preserve-state preserve-scroll>
        <Icon name="plus" small />Создать заказ</Link>
      <button type="button" role="menuitem" class="menu-item" @click="moveRequest(request, 'closed')"><Icon name="close" small />Закрыть без заказа</button>
    </template>
    <button v-if="request.status !== 'new'" type="button" role="menuitem" class="menu-item" @click="moveRequest(request, 'new')"><Icon name="back" small />Вернуть в заявки</button>
  </Menu>
</template>
