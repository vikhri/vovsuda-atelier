<script lang="ts">
/** Значки прототипа, 24×24, линией. */
const paths = {
  arrow: 'M4 12h15M13 6l6 6-6 6',
  back: 'M20 12H5M11 6l-6 6 6 6',
  check: 'M4 12.5l5 5L20 6.5',
  alert: 'M12 3l10 18H2L12 3zM12 10v5M12 18v.01',
  clip: 'M20 11.5l-8.2 8.2a5 5 0 01-7.1-7.1l8.5-8.5a3.3 3.3 0 014.7 4.7l-8.5 8.5a1.7 1.7 0 01-2.4-2.4l7.8-7.8',
  camera: 'M3.5 7.5h4L9.5 5h5l2 2.5h4v12h-17zM8.5 13a3.5 3.5 0 107 0 3.5 3.5 0 10-7 0',
  close: 'M6 6l12 12M18 6L6 18',
  phone: 'M5 3h4l2 5-2.5 1.5a11 11 0 006 6L16 13l5 2v4a2 2 0 01-2 2A17 17 0 013 5a2 2 0 012-2z',
  chat: 'M21 4L3 11l6 2 2 6 3-4 5 4 2-15z',
  search: 'M4.5 11a6.5 6.5 0 1013 0 6.5 6.5 0 10-13 0M16 16l4.5 4.5',
  cal: 'M3.5 5h17v15.5h-17zM3.5 10h17M8 3v4M16 3v4',
  out: 'M8 5h11v11M19 5L5 19',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 11.5v1M12 11.5v1M19 11.5v1',
  down: 'M6 9.5l6 6 6-6',
  ruble: 'M9 20.5v-17h5a4.7 4.7 0 010 9.4H6M6 16.7h8',
  bag: 'M5 8h14l1 12.5H4L5 8zM8.5 8V6.5a3.5 3.5 0 017 0V8',
  bell: 'M6 16.5V11a6 6 0 0112 0v5.5l1.5 1.5h-15L6 16.5zM10 20.5a2.2 2.2 0 004 0',
  reload: 'M19.5 12a7.5 7.5 0 11-2.2-5.3L20 9.5M20 4v5.5h-5.5',
}
export type IconName = keyof typeof paths
</script>
<script setup lang="ts">
defineProps<{ name: IconName; small?: boolean }>()
</script>

<template><svg class="icon" :class="{ 'icon-sm': small }" viewBox="0 0 24 24" aria-hidden="true"><path :d="paths[name]" /></svg></template>
