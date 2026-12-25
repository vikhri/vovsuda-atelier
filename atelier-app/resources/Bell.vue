<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { Link, router } from '@inertiajs/vue3'
import Icon from './Icon.vue'
import Menu from './Menu.vue'
import { events, leaving, lit, look, start, stop, unread } from './bell'
import { momentAt } from './format'
import { sound, toggle } from './sound'
/** Колокольчик в шапке: что сделали другие. Открыли список — всё в нём прочитано. */
onMounted(start)
onBeforeUnmount(stop)
/** Из карточки с несохранённым без вопроса не уходим. Нужная карточка уже открыта — просто закрываем список. */
function go(url: string) {
  if (url === location.pathname) return false
  if (!leaving.value) return true
  leaving.value().then(free => { if (free) router.visit(url, { preserveState: true, preserveScroll: true }) })
  return false
}
</script>

<template>
  <Menu class="bell" title="Уведомления" :label="unread ? 'Уведомления, новых: ' + unread : 'Уведомления'" @open="look(true)" @close="look(false)">
    <template #trigger><Icon name="bell" /><span v-if="unread" class="bell-count" aria-hidden="true">{{ unread }}</span></template>
    <div v-if="events.length" class="bell-list" role="none">
      <Link v-for="event in events" :key="event.id" role="menuitem" class="menu-item" :class="{ fresh: lit.has(event.id) }" :href="event.url"
        preserve-state preserve-scroll :on-before="() => go(event.url)">
        <span><b>{{ event.text }}</b><small>{{ [event.garment, event.customer].filter(Boolean).join(' · ') }}</small></span>
        <time :datetime="event.at.replace(' ', 'T') + 'Z'">{{ momentAt(event.at) }}</time>
      </Link>
    </div>
    <p v-else class="bell-none">Пока ничего нет</p>
    <button type="button" role="menuitemcheckbox" class="menu-item bell-sound" :aria-checked="sound" @click.stop="toggle">
      Звук<span class="count">{{ sound ? 'включён' : 'выключен' }}</span></button>
  </Menu>
</template>
