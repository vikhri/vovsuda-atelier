<script setup lang="ts">
import { Link } from '@inertiajs/vue3'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import { closeRequest, moving } from './move'
import { DONE, REQUESTS } from './queue'
import type { OrderRequest } from './format'
/** Заявка на доске: действия с ней, стадий у неё нет. */
defineProps<{ request: OrderRequest }>()
</script>

<template>
  <Menu class="st" :data-place="request.status === 'new' ? REQUESTS : DONE" title="Что сделать с заявкой"
    :disabled="moving === 'request' + request.id">
    <template #trigger>{{ request.status === 'new' ? 'Новая заявка' : 'Закрытая заявка' }}<Icon name="down" small /></template>
    <template v-if="request.status === 'new'">
      <Link role="menuitem" class="menu-item" :href="'/atelier/orders/new?request=' + request.id" preserve-state preserve-scroll>
        <Icon name="plus" small />Создать заказ</Link>
      <button type="button" role="menuitem" class="menu-item" @click="closeRequest(request, 'closed')"><Icon name="close" small />Закрыть без заказа</button>
    </template>
    <button v-else type="button" role="menuitem" class="menu-item" @click="closeRequest(request, 'new')"><Icon name="back" small />Вернуть в новые</button>
  </Menu>
</template>
