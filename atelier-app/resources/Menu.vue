<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { place } from './place'
/** Меню у кнопки: на компьютере рядом с ней, на телефоне — панель снизу. Пункты — элементы с role="menuitem" или "menuitemradio". */
defineProps<{ title: string; label?: string; disabled?: boolean }>()
defineOptions({ inheritAttrs: false })
const emit = defineEmits<{ open: []; close: [] }>()
const open = ref(false)
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const at = ref<Record<string, string>>({})
const items = () => [...panel.value?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? []]

async function show() {
  open.value = true
  emit('open')
  await nextTick()
  at.value = place(trigger.value!, panel.value!)
  const list = items()
  ;(list.find(item => item.matches('[role=menuitemradio][aria-checked=true]')) ?? list[0])?.focus({ preventScroll: true })
  addEventListener('resize', close)
}
function close() {
  if (!open.value) return
  open.value = false
  emit('close')
  removeEventListener('resize', close)
  trigger.value?.focus({ preventScroll: true })
}
onBeforeUnmount(() => removeEventListener('resize', close))
function key(event: KeyboardEvent) {
  const list = items(), now = list.indexOf(document.activeElement as HTMLElement)
  const to = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: -1 }[event.key]
  if (to !== undefined) list.at(to % list.length)?.focus()
  else if (event.key === 'Escape' || event.key === 'Tab') close()
  else return
  event.preventDefault()
  event.stopPropagation()
}
/** Выбор закрывает меню. Действие пункта к этому моменту уже запущено. */
const pick = (event: MouseEvent) => { if ((event.target as Element).closest('[role^=menuitem]')) close() }
</script>

<template>
  <button ref="trigger" type="button" v-bind="$attrs" aria-haspopup="menu" :aria-expanded="open" :aria-label="label" :title="label"
    :disabled="disabled" @click="open ? close() : show()"><slot name="trigger" /></button>
  <Teleport to="body">
    <div v-if="open" class="menu-layer" @keydown="key">
      <div class="menu-back" @click="close" @contextmenu.prevent="close"></div>
      <div ref="panel" class="menu" role="menu" :aria-label="title" :style="at" @click="pick">
        <p class="menu-title" aria-hidden="true">{{ title }}</p>
        <slot />
      </div>
    </div>
  </Teleport>
</template>
