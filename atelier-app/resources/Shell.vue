<script setup lang="ts">
import { Link, router, usePage } from '@inertiajs/vue3'
const page = usePage<{ me: { name: string; admin: boolean } }>()
const current = (url: string) => page.url.replace(/\/$/, '') === url ? 'page' : undefined
</script>

<template>
  <div class="old">
    <header><nav aria-label="Разделы">
      <span class="brand">VOVSUDA</span>
      <template v-if="page.props.me.admin">
        <Link href="/atelier/orders" :aria-current="current('/atelier/orders')">Очередь</Link>
        <Link href="/atelier/staff" :aria-current="current('/atelier/staff')">Сотрудники</Link>
      </template>
      <span class="who">{{ page.props.me.name }} · {{ page.props.me.admin ? 'Администратор' : 'Мастер' }}</span>
      <button class="link" @click="router.post('/atelier/logout')">Выйти</button>
    </nav></header>
    <main><slot /></main>
  </div>
</template>
