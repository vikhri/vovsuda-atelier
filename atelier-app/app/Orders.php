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
     * «Заметки и фото» с файлами и вложения заявки, по нему же проверяются действия мастера.
     * Согласование ведёт администратор: мастер такой заказ не видит, даже если раньше над ним работал.
     */
    public static function for(Employee $employee): Builder
    {
        abort_unless(in_array($employee->role, ['admin', 'master'], true), 403);
        return DB::table('orders')->when(!$employee->isAdmin(), fn ($query) => $query->where('stage', '!=', Talk::STAGE));
    }

    /** @param ?Employee $for сотрудник, который открыл заказ: невидимого ему заказа для него нет */
    public static function lock(int $id, ?Employee $for = null): object
    {
        return ($for ? self::for($for) : DB::table('orders'))->lockForUpdate()->find($id) ?? abort(404);
    }

    /** Колонка доски: стадия или «Завершённые». Переданное в доставку стоит в своей стадии, пока его не получили. */
    public static function place(object $order): string
    {
        return $order->cancelled_at !== null || in_array($order->handover_state, ['issued', 'delivered'], true)
            ? Workflow::DONE : $order->stage;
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
     * Перевод администратором из любой колонки в любую, кроме «Завершённых»: туда ведут отметка о выдаче и отмена.
     * Что его останавливает, решает Workflow::block, её проверяет вызывающая сторона.
     *
     * @param ?string $delivery цена доставки: её вносят, когда выставляют последний счёт
     */
    public static function shift(object $order, string $to, int $by, ?string $delivery = null): void
    {
        $from = self::place($order);
        if (self::closed($order)) {
            self::reopen($order, $by);
        }
        if ($to === Talk::STAGE) {
            self::talk($order, $from, $by);
            return;
        }
        if ($order->stage === Talk::STAGE) {
            Talk::agree($order, $by);
            if ($to === Talk::AGREED || $to === $order->stage) {
                return;
            }
            $from = $order->stage;
        }
        if ($to === 'payment' && $order->handover_method === 'delivery') {
            if ($delivery === null) {
                self::reject('delivery', 'Укажите стоимость доставки');
            }
            $paid = Billing::paid($order->id);
            Billing::ensureIdle($order->id, 'to');
            Billing::setDelivery($order, max(OrderController::kopecks($delivery),
                Billing::deliveryFloor($order, $paid, Billing::deliveryPaid($order->id))));
            if (Billing::balance($order, $paid) <= 0) {
                self::reject('delivery', 'Доплачивать нечего, вещь можно отправлять');
            }
        }
        self::move($order, $to, $by, 'to', $from);
    }

    /** Вернуть в согласование: неоплаченный счёт отзывается, оплаченное и история остаются. В RetailCRM статус прежний. */
    private static function talk(object $order, string $from, int $by): void
    {
        if ($order->stage !== Talk::STAGE) {
            Billing::ensureIdle($order->id, 'to');
            Billing::revoke($order->id);
            DB::table('orders')->where('id', $order->id)->update(['stage' => Talk::STAGE, 'draft' => null]);
        }
        if (Talk::agreed($order)) {
            self::record($order->id, $from, Talk::STAGE, $by);
        }
        $order->stage = Talk::STAGE;
    }

    /** Завершённый заказ снова в работе: отмена и отметки о выдаче сняты, в истории они остаются. */
    private static function reopen(object $order, int $by): void
    {
        if ($order->cancelled_at !== null) {
            DB::table('order_cancellations')->where('order_id', $order->id)->whereNull('reverted_at')
                ->update(['reverted_by' => $by, 'reverted_at' => now()]);
        }
        if ($order->handover_state !== null) {
            Handover::clear($order, $by);
            Receipts::reopen($order->id);
        }
        DB::table('orders')->where('id', $order->id)->update(['cancelled_at' => null, 'handover_state' => null]);
        $order->cancelled_at = $order->handover_state = null;
    }

    /** Заказ передан в работу впервые: с этого он появляется у мастера, клиента и в RetailCRM. */
    public static function created(object $order, string $stage, int $by): void
    {
        DB::table('orders')->where('id', $order->id)->update(['stage' => $stage]);
        $order->stage = $stage;
        self::record($order->id, null, $stage, $by);
        CrmSync::order($order->id, $order->uuid, $stage);
        // Письмо о заказе раньше счёта: у пошива первый счёт входит в него, см. Notices::invoice.
        Notices::order($order->id, $stage === 'prepay');
        Billing::auto($order, $by);
    }

    /** Почта для кабинета. Смена сразу меняет, кто видит заказ, гасит ссылку на оплату из прежних писем и пишется в историю. */
    public static function setEmail(object $order, ?string $email, int $by, bool $log = true): void
    {
        if ($order->email === $email) {
            return; // Повтор не создаёт запись.
        }
        $token = $email === null ? null : PayLinkController::token();
        DB::table('orders')->where('id', $order->id)->update(['email' => $email, 'pay_token' => $token]);
        $order->pay_token = $token;
        if ($log) {
            DB::table('order_email_changes')->insert([
                'order_id' => $order->id, 'from_value' => $order->email, 'to_value' => $email,
                'created_by' => $by, 'created_at' => now(),
            ]);
        }
        $order->email = $email;
    }

    /**
     * Перевод сотрудником вместе с тем, что при нём происходит само: из «Ожидает финальной оплаты» неоплаченный счёт
     * отзывается, в стадиях оплаты счёт уходит. Права и разрешённые переводы проверяет вызывающая сторона.
     *
     * @param string $field поле формы для ошибки
     * @param ?string $from откуда, для истории: у завершённого заказа это не стадия
     */
    public static function move(object $order, string $to, int $by, string $field = 'to', ?string $from = null): void
    {
        if ($order->stage === 'payment' || $to === 'payment') {
            // Начатый платёж отменить нельзя. Счёт первого этапа, если он ещё открыт, войдёт в последний.
            Billing::ensureIdle($order->id, $field);
            Billing::revoke($order->id);
        }
        self::moveStage($order, $to, $by, $from);
        Billing::auto($order, $by);
    }

    /**
     * Предоплата получена: заказ сам встаёт в работу. Начатый без неё остаётся в своей стадии.
     *
     * @return ?string новая стадия
     */
    public static function prepaid(int $id): ?string
    {
        $order = self::lock($id);
        if ($order->stage === 'prepay' && !self::closed($order) && !Billing::unprepaid($order, Billing::paid($id))) {
            self::moveStage($order, 'work', null);
            return 'work';
        }
        return null;
    }

    /** Смена стадии с записью в историю. Без сотрудника ($by = null) её сменила программа. */
    private static function moveStage(object $order, string $to, ?int $by, ?string $from = null): void
    {
        DB::table('orders')->where('id', $order->id)->update(['stage' => $to]);
        $change = self::record($order->id, $from ?? $order->stage, $to, $by);
        $order->stage = $to;
        CrmSync::status($order->id, 'stage:'.$change, $to);
        Notices::status($order->id);
    }

    private static function record(int $order, ?string $from, string $to, ?int $by): int
    {
        Bell::add($from === null ? 'order' : 'stage', $order, $to, $by);
        return DB::table('order_stage_changes')->insertGetId([
            'order_id' => $order, 'from_stage' => $from, 'to_stage' => $to, 'created_by' => $by, 'created_at' => now(),
        ]);
    }
}
