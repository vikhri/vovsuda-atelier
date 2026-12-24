import front from './img/jacket.jpg'
import skirt from './img/skirt.jpg'
import knit from './img/knit.jpg'

/** Модели на главной и в подсказке к полю «Изделие». */
export const models = [
  ['Жакет с пелериной', 'шерсть', front], ['Мини-юбка к жакету', 'шерсть', skirt], ['Водолазка плиссе', 'трикотаж', knit],
] as const
