<?php

namespace App;

/**
 * Виды услуг и производственные стадии заказа.
 *
 * Переходы согласованы в #3, таблица — в README. Выдача, оплата и встречи
 * ведутся отдельно от стадии.
 */
final class Workflow
{
    public const SERVICES = [
        'pattern' => 'Пошив по готовым лекалам',
        'custom' => 'Разработка и пошив новой модели',
        'repair' => 'Ремонт и подгонка',
    ];

    public const STAGES = [
        'sewing' => 'В пошиве',
        'fixes' => 'Вносим правки',
        'finishing' => 'Финальная отделка',
        'ready' => 'Готово к выдаче',
    ];

    public const FIRST = 'sewing';

    /** Переходы для всех видов услуг. */
    public const TRANSITIONS = [
        'sewing' => ['fixes', 'finishing'],
        'fixes' => ['finishing'],
        'finishing' => ['fixes', 'ready'],
        'ready' => ['fixes'],
    ];

    /** Ремонт и подгонка может сразу перейти к выдаче, минуя правки и отделку. */
    public const SKIPS = [
        'repair' => ['sewing' => ['ready'], 'fixes' => ['ready']],
    ];

    /** @return list<string> */
    public static function moves(string $service, string $stage): array
    {
        return array_values(array_unique(array_merge(
            self::TRANSITIONS[$stage] ?? [], self::SKIPS[$service][$stage] ?? [],
        )));
    }

    public static function allows(string $service, string $from, string $to): bool
    {
        return in_array($to, self::moves($service, $from), true);
    }

    /**
     * Последний действующий переход, который можно вернуть.
     * Возврат отменяет верхний переход стека, поэтому возвраты можно повторять подряд.
     * Запись о создании заказа (from_stage = null) не возвращается.
     *
     * @param iterable<object{id:int,from_stage:?string,reverts_id:?int}> $history по возрастанию id
     */
    public static function undoable(iterable $history): ?object
    {
        $stack = [];
        foreach ($history as $change) {
            if ($change->reverts_id) {
                array_pop($stack);
            } else {
                $stack[] = $change;
            }
        }
        $top = end($stack) ?: null;
        return $top && $top->from_stage !== null ? $top : null;
    }
}
