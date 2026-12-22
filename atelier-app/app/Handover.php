<?php

namespace App;

/**
 * Получение изделия: выдача клиентке и входящая доставка вещи в ремонт.
 * Согласовано в #4, описание — в README. Это не стадия: стадия описывает изделие,
 * получение — что с ним случилось после готовности.
 */
final class Handover
{
    public const METHODS = [
        'pickup' => 'Самовывоз из ателье',
        'delivery' => 'Доставка',
    ];

    /** Пока изделие не выдано и не передано, отметки нет (null). */
    public const STATES = [
        'issued' => 'Выдано',
        'sent' => 'Передано в доставку',
        'delivered' => 'Доставлено',
    ];

    /** Только для ремонта и подгонки. */
    public const INBOUND = [
        'waiting' => 'Ожидаем вещь',
        'received' => 'Вещь в ателье',
    ];

    /** Отметка => [поле заказа, способ выдачи или null, из, в, может ли мастер, нужна готовность]. */
    public const MARKS = [
        'issue' => ['handover_state', 'pickup', null, 'issued', true, true],
        'send' => ['handover_state', 'delivery', null, 'sent', false, true],
        'deliver' => ['handover_state', 'delivery', 'sent', 'delivered', false, false],
        'receive' => ['inbound_state', null, 'waiting', 'received', true, false],
    ];

    /**
     * Отметки, доступные сейчас.
     *
     * @param bool $ready стадия «Готово к выдаче», нет открытой встречи и незаписанного итога
     * @return list<string>
     */
    public static function marks(object $order, bool $admin, bool $ready): array
    {
        return array_keys(array_filter(self::MARKS, fn ($rule) => ($admin || $rule[4])
            && ($rule[1] === null || $rule[1] === $order->handover_method)
            && $order->{$rule[0]} === $rule[2] && (!$rule[5] || $ready)));
    }

    /** Изделие у клиентки или у доставки: стадия и встречи закрыты. */
    public static function frozen(object $order): bool
    {
        return $order->handover_state !== null;
    }

    /**
     * Последняя действующая смена поля, которую можно вернуть. Возвраты можно повторять подряд.
     *
     * @param iterable<object{id:int,field:string,reverts_id:?int}> $history по возрастанию id
     */
    public static function undoable(iterable $history, string $field): ?object
    {
        $stack = [];
        foreach ($history as $change) {
            if ($change->field !== $field) {
                continue;
            }
            if ($change->reverts_id) {
                array_pop($stack);
            } else {
                $stack[] = $change;
            }
        }
        return end($stack) ?: null;
    }
}
