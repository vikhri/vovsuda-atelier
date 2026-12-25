import { ref } from 'vue'

const media = matchMedia('(min-width:821px)')
/** Широкий экран: доска и карточка поверх неё. На узком — список и карточка отдельным экраном. */
export const wide = ref(media.matches)
media.addEventListener('change', () => { wide.value = media.matches })
