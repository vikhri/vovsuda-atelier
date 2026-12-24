<script setup lang="ts">
import { icons } from './icons'
defineProps<{ name: keyof typeof icons }>()
</script>

<template>
  <svg :width="icons[name][0]" :height="icons[name][1]" :viewBox="icons[name][2]" :class="'si si-' + name" aria-hidden="true" v-html="icons[name][3]"></svg>
</template>
