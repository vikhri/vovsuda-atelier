<script setup lang="ts">
import { Link, router, usePage } from '@inertiajs/vue3'
import Bell from './Bell.vue'
import { forget } from './bell'
import logo from './img/logo-white.png'
/** Тёмная шапка рабочего места. Разделы видны только после входа: на экранах входа их нет. */
const props = defineProps<{ section?: 'orders' | 'staff' }>()
const page = usePage<{ me: { name: string; admin: boolean } | null }>()
if (!props.section) forget()
</script>

<template>
  <header class="adm-top on-taupe" :class="{ wide: section }">
    <a class="logo" href="/atelier/orders" aria-label="VOVSUDA — рабочее место ателье"><img :src="logo" alt="" width="1052" height="124"></a>
    <span class="sect">Ателье</span>
    <nav v-if="section && page.props.me?.admin" aria-label="Разделы">
      <Link href="/atelier/orders" :aria-current="section === 'orders' ? 'page' : undefined">Заказы</Link>
      <Link href="/atelier/staff" :aria-current="section === 'staff' ? 'page' : undefined">Сотрудники</Link>
    </nav>
    <template v-if="section && page.props.me">
      <span class="me">{{ page.props.me.admin ? 'Администратор' : 'Мастер' }} · {{ page.props.me.name }}</span>
      <Bell />
      <button type="button" class="link out" @click="router.post('/atelier/logout')">Выйти</button>
    </template>
  </header>
</template>
