import { ref } from 'vue'

/** Сигнал о новом событии. Звук собирает сам браузер, файла нет. Выбор «выключен» помнит это устройство. */
const OFF = 'atelier-bell-off', LAST = 'atelier-bell-last'
export const sound = ref(!localStorage.getItem(OFF))
let context: AudioContext | null = null

/** Браузер разрешает звук только после нажатия на странице. До него сигнала нет, и это не ошибка. */
function unlock() {
  try {
    context ??= new AudioContext()
    if (context.state !== 'running') context.resume().catch(() => {})
  } catch { /* Звука в этом браузере нет. */ }
}
for (const name of ['click', 'keydown']) addEventListener(name, unlock, { capture: true, passive: true })

/** Две тихие ноты, вторая выше. */
function play() {
  if (context?.state !== 'running') return
  for (const [pitch, after] of [[659, 0], [880, .14]]) {
    const at = context.currentTime + after, tone = context.createOscillator(), volume = context.createGain()
    tone.frequency.value = pitch
    volume.gain.setValueAtTime(0, at)
    volume.gain.linearRampToValueAtTime(.12, at + .015)
    volume.gain.exponentialRampToValueAtTime(.001, at + .5)
    tone.connect(volume).connect(context.destination)
    tone.start(at)
    tone.stop(at + .5)
  }
}
/** Рабочее место открыто в нескольких вкладках: об одном событии сигналит та, что узнала первой. */
export function ring(id: number) {
  if (localStorage.getItem(OFF) || localStorage.getItem(LAST) === String(id)) return
  localStorage.setItem(LAST, String(id))
  play()
}
export function toggle() {
  sound.value = !sound.value
  if (sound.value) {
    localStorage.removeItem(OFF)
    play() // Сразу слышно, как он звучит.
  } else localStorage.setItem(OFF, '1')
}
