<?php

namespace App;

use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/** Общие операции над заказом внутри транзакции. */
final class Orders
{
    public static function lock(int $id): object
    {
        $order = DB::table('orders')->lockForUpdate()->find($id);
        abort_unless($order, 404);
        return $order;
    }

    /** @return never */
    public static function reject(string $field, string $message): void
    {
        throw ValidationException::withMessages([$field => $message]);
    }

    /**
     * Открытая встреча или состоявшаяся примерка без итога.
     *
     * @param iterable<object{status:string,outcome:?string}> $meetings
     */
    public static function pending(iterable $meetings): ?object
    {
        foreach ($meetings as $meeting) {
            if (in_array($meeting->status, Fittings::OPEN, true)
                || ($meeting->status === 'held' && $meeting->outcome === null)) {
                return $meeting;
            }
        }
        return null;
    }

    /** Изделие можно выдать или передать в доставку. */
    public static function ready(object $order, iterable $meetings): bool
    {
        return $order->stage === 'ready' && !self::pending($meetings);
    }

    public static function meetings(int $id): iterable
    {
        return DB::table('order_meetings')->where('order_id', $id)->orderBy('id')->get();
    }

    /** Смена стадии с записью в историю. Проверки перехода — на вызывающей стороне. */
    public static function moveStage(object $order, string $to, int $by, ?int $reverts = null): void
    {
        DB::table('orders')->where('id', $order->id)->update(['stage' => $to]);
        $change = DB::table('order_stage_changes')->insertGetId([
            'order_id' => $order->id, 'from_stage' => $order->stage, 'to_stage' => $to,
            'reverts_id' => $reverts, 'created_by' => $by, 'created_at' => now(),
        ]);
        CrmSync::status($order->id, 'stage:'.$change, $to);
        Notices::status($order->id);
    }
}
