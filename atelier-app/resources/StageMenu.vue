<script setup lang="ts">
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import { closeRequest, moveStage, moving, undoStage } from './move'
import { DONE, orderTag, placeOf, REQUESTS } from './queue'
import type { Order, OrderRequest, Titles } from './format'
import { Link } from '@inertiajs/vue3'
/** Стадия стрелкой. Если её можно сменить, это кнопка с меню разрешённых переходов; закрытый заказ — просто надпись. */
defineProps<{ order?: Order; request?: OrderRequest; titles: Titles }>()
</script>

<template>
  <template v-if="order">
    <Menu v-if="order.moves.length || order.undo" class="st" :data-place="order.stage" title="Сменить стадию"
      :disabled="moving === 'order' + order.id">
      <template #trigger><span class="sr">Стадия: </span>{{ titles.stages[order.stage] ?? order.stage }}<Icon name="down" small /></template>
      <button v-for="to in order.moves" :key="to" type="button" role="menuitem" class="st" :data-place="to"
        @click="moveStage(order, to, titles)">Перевести в «{{ titles.stages[to] ?? to }}»</button>
      <button v-if="order.undo" type="button" role="menuitem" class="menu-item" @click="undoStage(order, titles)">
        <Icon name="back" small /><span>Вернуть в «{{ titles.stages[order.undo.to] ?? order.undo.to }}»<small>Отменить последний перевод</small></span></button>
    </Menu>
    <span v-else class="st" :data-place="placeOf(order)"><span class="sr">Состояние: </span>{{ orderTag(order, titles) }}</span>
  </template>
  <Menu v-else-if="request" class="st" :data-place="request.status === 'new' ? REQUESTS : DONE" title="Что сделать с заявкой"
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
