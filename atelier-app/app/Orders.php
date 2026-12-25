<?php

namespace App;

use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/** Общие операции над заказом внутри транзакции. */
final class Orders
{
    /**
     * Заказы, которые видит сотрудник. Единственное место этого правила: по нему открываются доска, карточка,
     * «Заметки и фото» с файлами и вложения заявки.
     */
    public static function for(Employee $employee): Builder
    {
        abort_unless(in_array($employee->role, ['admin', 'master'], true), 403);
        return DB::table('orders');
    }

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

    /** Работа по заказу закончена: изделие отдано или заказ отменён. Стадия, примерки и цена закрыты. */
    public static function closed(object $order): bool
    {
        return Handover::frozen($order) || $order->cancelled_at !== null;
    }

    /** Изделие готово к выдаче. Вещь по отменённому заказу отдаём в любой стадии. Оплату проверяет Billing::settled. */
    public static function ready(object $order, iterable $meetings): bool
    {
        return $order->cancelled_at !== null || (in_array($order->stage, ['ready', 'payment'], true) && !self::pending($meetings));
    }

    public static function meetings(int $id): iterable
    {
        return DB::table('order_meetings')->where('order_id', $id)->orderBy('id')->get();
    }

    /**
     * Перевод сотрудником вместе с тем, что при нём происходит само: из «Ожидает финальной оплаты» неоплаченный счёт
     * отзывается, в стадиях оплаты счёт уходит. Права и разрешённые переводы проверяет вызывающая сторона.
     *
     * @param string $field поле формы для ошибки
     */
    public static function move(object $order, string $to, int $by, string $field = 'to'): void
    {
        if ($order->stage === 'payment' || $to === 'payment') {
            // Начатый платёж отменить нельзя. Счёт первого этапа, если он ещё открыт, войдёт в последний.
            Billing::ensureIdle($order->id, $field);
            Billing::revoke($order->id);
        }
        self::moveStage($order, $to, $by);
        Billing::auto($order, $by);
    }

    /** Предоплата получена: заказ сам встаёт в работу. Начатый без неё остаётся в своей стадии. */
    public static function prepaid(int $id): void
    {
        $order = self::lock($id);
        if ($order->stage === 'prepay' && !self::closed($order) && !Billing::unprepaid($order, Billing::paid($id))) {
            self::moveStage($order, 'work', null);
        }
    }

    /** Смена стадии с записью в историю. Без сотрудника ($by = null) её сменила программа. */
    private static function moveStage(object $order, string $to, ?int $by): void
    {
        DB::table('orders')->where('id', $order->id)->update(['stage' => $to]);
        $change = DB::table('order_stage_changes')->insertGetId([
            'order_id' => $order->id, 'from_stage' => $order->stage, 'to_stage' => $to,
            'created_by' => $by, 'created_at' => now(),
        ]);
        $order->stage = $to;
        CrmSync::status($order->id, 'stage:'.$change, $to);
        Notices::status($order->id);
    }
}
