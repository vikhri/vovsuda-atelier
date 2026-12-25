<script setup lang="ts">
import Icon from './Icon.vue'
import type { Tone } from './queue'
/** Заголовок карточки: изделие, клиент, номер и срок. */
defineProps<{ title: string; who?: string; no?: string; due?: string; tone?: Tone }>()
</script>

<template>
  <header class="acard-head">
    <h2 id="card-title" tabindex="-1">{{ title }}</h2>
    <p v-if="who" class="meta"><span>{{ who }} · {{ no }}</span>
      <span v-if="due" class="head-due" :class="tone"><Icon name="cal" small />{{ due }}</span></p>
  </header>
</template>
