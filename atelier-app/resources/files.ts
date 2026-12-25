import { onBeforeUnmount, ref } from 'vue'

export const PHOTOS: Record<string, string> = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP' }

/** В «Заметках и фото» есть неотправленное: перед закрытием карточки спросим. */
export const unsent = ref(false)

/**
 * Файлы из выбора, перетаскивания и буфера обмена: тип, размер и число проверяются сразу.
 *
 * @param files список в форме, файлы добавляются в него
 * @param types MIME → название
 */
export function useFiles(files: () => File[], types: Record<string, string>, limits: { files: number; mb: number }) {
  const names = Object.values(types)
  const previews = ref<string[]>([])
  const notice = ref('')
  function add(list: FileList | File[] | null | undefined) {
    notice.value = ''
    for (const file of Array.from(list ?? [])) {
      if (!types[file.type]) notice.value = `«${file.name}»: подходят только ${names.slice(0, -1).join(', ')} и ${names.at(-1)}`
      else if (file.size > limits.mb * 1024 * 1024) notice.value = `«${file.name}» больше ${limits.mb} МБ`
      else if (files().length >= limits.files) notice.value = `Можно приложить не больше ${limits.files} файлов`
      else {
        files().push(file)
        previews.value.push(file.type.startsWith('image/') ? URL.createObjectURL(file) : '')
      }
    }
  }
  function remove(index: number) {
    files().splice(index, 1)
    URL.revokeObjectURL(previews.value.splice(index, 1)[0])
    notice.value = ''
  }
  const clear = () => { while (files().length) remove(0) }
  /** Поле выбора очищаем: тот же файл можно выбрать снова. */
  function pick(event: Event) {
    const input = event.target as HTMLInputElement
    add(input.files)
    input.value = ''
  }
  onBeforeUnmount(() => previews.value.forEach(url => URL.revokeObjectURL(url)))
  return { previews, notice, add, remove, clear, pick }
}
