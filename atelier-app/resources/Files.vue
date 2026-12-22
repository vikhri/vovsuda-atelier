<script setup lang="ts">
import type { Attachment } from './format'
defineProps<{ files: Attachment[] }>()
</script>

<template>
  <div v-if="files.length" class="files" aria-label="Вложения">
    <a v-for="file in files" :key="file.url" :href="file.url" target="_blank" rel="noopener" :title="file.name">
      <img v-if="file.image" :src="file.url" :alt="file.name" loading="lazy">
      <span v-else>{{ file.name }}</span>
    </a>
  </div>
</template>
