<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
/** Меню у кнопки: на компьютере рядом с ней, на телефоне — панель снизу. Пункты — элементы с role="menuitem" или "menuitemradio". */
defineProps<{ title: string; label?: string; disabled?: boolean }>()
defineOptions({ inheritAttrs: false })
const open = ref(false)
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const at = ref<Record<string, string>>({})
const items = () => [...panel.value?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? []]

async function show() {
  open.value = true
  await nextTick()
  const from = trigger.value!.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = panel.value!
  const under = from.bottom + 4 + h < innerHeight || from.top < h + 12
  at.value = {
    '--x': Math.max(8, Math.min(from.left, innerWidth - w - 8)) + 'px',
    '--y': Math.max(8, under ? Math.min(from.bottom + 4, innerHeight - h - 8) : from.top - h - 4) + 'px',
  }
  const list = items()
  ;(list.find(item => item.getAttribute('aria-checked') === 'true') ?? list[0])?.focus({ preventScroll: true })
  addEventListener('resize', close)
}
function close() {
  if (!open.value) return
  open.value = false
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
