<?php

namespace App;

/**
 * Виды услуг и производственные стадии заказа.
 *
 * Стадии и переходы взяты из ТЗ («Правила процесса») и prototype-2. Выдача,
 * оплата и встречи ведутся отдельно от стадии. Открытые вопросы — в README.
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

    /** Согласованные переходы: итог примерки, завершение отделки, повторная примерка после отделки. */
    public const TRANSITIONS = [
        'sewing' => ['fixes', 'finishing'],
        'fixes' => ['finishing'],
        'finishing' => ['fixes', 'ready'],
        'ready' => [],
    ];

    public static function allows(string $from, string $to): bool
    {
        return in_array($to, self::TRANSITIONS[$from] ?? [], true);
    }
}
