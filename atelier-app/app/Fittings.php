<?php

namespace App;

/**
 * Встречи-примерки и итог примерки. Таблица согласована в #4 и #65, описание — в README.
 * Стадию меняют две вещи: назначенная примерка (work → fitting) и её итог.
 */
final class Fittings
{
    public const STATUSES = [
        'proposed' => 'Предложено',
        'confirmed' => 'Подтверждена',
        'reschedule' => 'Запрошен перенос',
        'held' => 'Состоялась',
        'noshow' => 'Неявка',
    ];

    /** Встреча открыта, пока не отмечено «Состоялась» или «Неявка». */
    public const OPEN = ['proposed', 'confirmed', 'reschedule'];

    /** Действие => [из состояний, в состояние]. Доступны и администратору, и мастеру (#13). */
    public const ACTIONS = [
        'confirm' => [['proposed'], 'confirmed'],
        'request' => [['proposed', 'confirmed'], 'reschedule'],
        'move' => [['proposed', 'confirmed', 'reschedule'], 'proposed'],
        'held' => [['confirmed'], 'held'],
        'noshow' => [['confirmed'], 'noshow'],
    ];

    /** Решение после примерки => стадия. До #65 были again и finish, они остались в прежних записях. */
    public const DECISIONS = [
        'rework' => 'work',
        'done' => 'ready',
    ];

    /** Итог без правок: текст при «Всё готово» необязателен. */
    public const NOTHING = 'Без правок';

    /** @return list<string> */
    public static function actions(string $status): array
    {
        return array_keys(array_filter(self::ACTIONS, fn ($rule) => in_array($status, $rule[0], true)));
    }

    /**
     * Решения, доступные из текущей стадии. Итог ведёт в работу, а начать её без предоплаты может только администратор.
     *
     * @return list<string>
     */
    public static function decisions(string $stage, bool $admin): array
    {
        return $stage !== Talk::STAGE && ($admin || $stage !== 'prepay') ? array_keys(self::DECISIONS) : [];
    }
}
