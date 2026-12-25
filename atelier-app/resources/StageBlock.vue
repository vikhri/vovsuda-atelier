<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import Blk from './Blk.vue'
import FieldError from './FieldError.vue'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import StageMenu from './StageMenu.vue'
import { changedAt, type Order, type Titles } from './format'
import { moveStage, moving } from './move'
import { DONE, orderTag } from './queue'
import { BLOCKS, goTo, type Step } from './step'

/** Стадия: весь путь заказа, что нужно сейчас, отмена заказа. Стадия меняется здесь же, на своей стрелке. */
const props = defineProps<{ order: Order; titles: Titles; now: Step }>()
const ended = computed(() => props.order.cancelled || !!props.order.handover.state)
const path = computed(() => {
  const keys = Object.keys(props.titles.stages), here = keys.indexOf(props.order.stage)
  // Пройденные стадии без возвращённых переводов: ремонт может пропустить правки и отделку.
  const passed: string[] = []
  for (const h of props.order.history) h.revert ? passed.pop() : passed.push(h.to_stage)
  return [...keys.map((key, i) => ({
    key, title: props.titles.stages[key],
    state: i === here && !ended.value ? 'now' : i > here ? 'ahead' : i === here || passed.includes(key) ? 'done' : 'skip',
  })), { key: DONE, title: ended.value ? orderTag(props.order, props.titles) : 'Выдача', state: ended.value ? 'now' : 'ahead' }]
})
const SAY: Record<string, string> = { done: 'пройдена', skip: 'пропущена', ahead: 'впереди' }

const line = ref<HTMLElement>()
/** На телефоне путь прокручивается: начинаем с нынешней стадии. */
const settle = async () => {
  await nextTick()
  const now = line.value?.querySelector<HTMLElement>('.now')
  if (now) line.value!.scrollLeft = now.offsetLeft - line.value!.offsetLeft
}
onMounted(settle)
watch(() => orderTag(props.order, props.titles), settle)

const asking = ref(false)
const cancel = useForm({ reason: '' })
const act = useForm({})
const url = (name: string) => '/atelier/orders/' + props.order.id + '/' + name
const doCancel = () => cancel.post(url('cancel'), { preserveScroll: true, onSuccess() { asking.value = false; cancel.reset() } })
async function ask() {
  asking.value = true
  await nextTick()
  document.getElementById('p-reason')?.focus()
}
</script>

<template>
  <Blk id="stage" :now="now.block === 'stage'">
    <template v-if="order.billing?.can_cancel" #menu>
      <Menu class="dots" title="Заказ" label="Ещё действия с заказом">
        <template #trigger><Icon name="more" /></template>
        <button type="button" role="menuitem" class="menu-item danger" @click="ask"><Icon name="close" small />Отменить заказ</button>
      </Menu>
    </template>
    <ol ref="line" class="path" aria-label="Путь заказа">
      <li v-for="item in path" :key="item.key" :class="item.state" :aria-current="item.state === 'now' ? 'step' : undefined">
        <StageMenu v-if="item.state === 'now'" :order="order" :titles="titles" />
        <span v-else class="st" :data-place="item.key"><Icon v-if="item.state === 'done'" name="check" small />{{ item.title }}
          <span class="sr">, {{ SAY[item.state] }}</span></span>
      </li>
    </ol>
    <form v-if="asking && order.billing?.can_cancel" class="panel" @submit.prevent="doCancel">
      <div class="field"><label for="p-reason">Причина отмены</label>
        <input id="p-reason" v-model="cancel.reason" class="input" maxlength="500" required></div>
      <p class="hint">Неоплаченный счёт отзовём, вещь и ткань можно будет отдать без оплаты. Возврат денег оформите после отмены.</p>
      <FieldError v-if="cancel.hasErrors">{{ cancel.errors.reason }}</FieldError>
      <div class="acts"><button class="btn ghost sm danger" :disabled="cancel.processing">Отменить заказ № {{ order.id }}</button>
        <button type="button" class="btn ghost sm" @click="asking = false">Не отменять</button></div>
    </form>
    <div v-else class="nowbox">
      <div>
        <p class="nowbox-title">{{ now.title }}</p>
        <p v-if="now.meta" class="nowbox-meta">{{ now.meta }}</p>
        <p v-if="order.billing?.cancel" class="nowbox-meta">Отменён {{ changedAt(order.billing.cancel.created_at) }}. Причина: {{ order.billing.cancel.reason }}</p>
      </div>
      <button v-if="now.block === 'stage' && now.main" type="button" class="btn" :disabled="!!moving"
        @click="moveStage(order, now.main, titles)">Перевести в «{{ titles.stages[now.main] }}»</button>
      <button v-else-if="now.block" type="button" class="link jump" @click="goTo(now.block)">К блоку «{{ BLOCKS[now.block] }}»<Icon name="down" small /></button>
      <button v-if="order.billing?.can_restore" type="button" class="btn ghost sm" :disabled="act.processing"
        @click="act.post(url('restore'), { preserveScroll: true })">Вернуть заказ в работу</button>
      <FieldError v-if="act.hasErrors">{{ Object.values(act.errors)[0] }}</FieldError>
    </div>
  </Blk>
</template>
