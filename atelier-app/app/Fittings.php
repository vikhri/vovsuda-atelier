<?php

namespace App;

/**
 * Встречи-примерки и итог примерки. Таблица согласована в #4, описание — в README.
 * Состояние встречи меняется независимо от стадии; стадию меняет только итог примерки
 * через Workflow.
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

    /** Решение после примерки => стадия. */
    public const DECISIONS = [
        'again' => 'fixes',
        'finish' => 'finishing',
    ];

    /** @return list<string> */
    public static function actions(string $status): array
    {
        return array_keys(array_filter(self::ACTIONS, fn ($rule) => in_array($status, $rule[0], true)));
    }

    /**
     * Решения, доступные из текущей стадии: заказ уже в нужной стадии или переход согласован.
     *
     * @return list<string>
     */
    public static function decisions(string $service, string $stage): array
    {
        return array_keys(array_filter(self::DECISIONS,
            fn ($to) => $to === $stage || Workflow::allows($service, $stage, $to)));
    }
}
