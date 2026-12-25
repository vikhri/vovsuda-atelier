/** Место всплывающей панели .menu: под элементом, а если там тесно — над ним. На телефоне панель снизу, её ставит CSS. */
export function place(from: HTMLElement, panel: HTMLElement): Record<string, string> {
  const at = from.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = panel
  const under = at.bottom + 4 + h < innerHeight || at.top < h + 12
  return {
    '--x': Math.max(8, Math.min(at.left, innerWidth - w - 8)) + 'px',
    '--y': Math.max(8, under ? Math.min(at.bottom + 4, innerHeight - h - 8) : at.top - h - 4) + 'px',
  }
}
