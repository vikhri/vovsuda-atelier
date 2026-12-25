<?php

namespace App;

use Illuminate\Support\Facades\DB;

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

    /** Отметка => [поле заказа, способ выдачи или null, из, в, нужна готовность]. Ставят и администратор, и мастер (#13). */
    public const MARKS = [
        'issue' => ['handover_state', 'pickup', null, 'issued', true],
        'send' => ['handover_state', 'delivery', null, 'sent', true],
        'deliver' => ['handover_state', 'delivery', 'sent', 'delivered', false],
        'receive' => ['inbound_state', null, 'waiting', 'received', false],
    ];

    /**
     * Отметки, доступные сейчас.
     *
     * @param bool $ready изделие готово (стадии «Готово к выдаче» и «Ожидает финальной оплаты»), нет открытой встречи и незаписанного итога
     * @return list<string>
     */
    public static function marks(object $order, bool $ready): array
    {
        return array_keys(array_filter(self::MARKS, fn ($rule) => ($rule[1] === null || $rule[1] === $order->handover_method)
            && $order->{$rule[0]} === $rule[2] && (!$rule[4] || $ready)));
    }

    /** Изделие у клиентки или у доставки: стадия и встречи закрыты. */
    public static function frozen(object $order): bool
    {
        return $order->handover_state !== null;
    }

    /** Запись в историю получения. */
    public static function record(int $order, string $field, ?string $from, ?string $to, int $by, ?int $reverts = null): int
    {
        return DB::table('order_handover_changes')->insertGetId([
            'order_id' => $order, 'field' => $field, 'from_value' => $from, 'to_value' => $to,
            'reverts_id' => $reverts, 'created_by' => $by, 'created_at' => now(),
        ]);
    }

    /** Снять все отметки о выдаче: в истории каждая отменяется отдельной записью. */
    public static function clear(object $order, int $by): void
    {
        $history = fn () => DB::table('order_handover_changes')->where('order_id', $order->id)->orderBy('id')->get();
        while ($top = self::undoable($history(), 'handover_state')) {
            self::record($order->id, 'handover_state', $top->to_value, $top->from_value, $by, $top->id);
        }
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
