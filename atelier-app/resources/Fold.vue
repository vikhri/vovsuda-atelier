<script setup lang="ts">
/** Свёрнутый блок. alert раскрывает его сам: внутри проблема. */
defineProps<{ id: string; title: string; hint?: string; alert?: boolean }>()
</script>

<template>
  <details :id="'b-' + id" class="blk fold" :class="[id, { alert }]" :open="alert" tabindex="-1">
    <summary><h3>{{ title }}</h3><span v-if="hint" class="fold-hint">{{ hint }}</span></summary>
    <div><slot /></div>
  </details>
</template>
