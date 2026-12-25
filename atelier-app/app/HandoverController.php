<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/** Выдача клиентке и входящая доставка. Правила — в Handover. */
class HandoverController
{
    private static function record(int $order, string $field, ?string $from, ?string $to, int $by, ?int $reverts = null): int
    {
        return DB::table('order_handover_changes')->insertGetId([
            'order_id' => $order, 'field' => $field, 'from_value' => $from, 'to_value' => $to,
            'reverts_id' => $reverts, 'created_by' => $by, 'created_at' => now(),
        ]);
    }

    public function mark(Request $request, int $id)
    {
        abort_unless($request->user()->canMoveStages(), 403);
        $mark = $request->validate(['mark' => ['required', 'string', Rule::in(array_keys(Handover::MARKS))]])['mark'];
        [$field, $method, $from, $to, $needsReady] = Handover::MARKS[$mark];
        $user = $request->user();

        DB::transaction(function () use ($user, $id, $mark, $field, $method, $from, $to, $needsReady) {
            $order = Orders::lock($id);
            if ($order->{$field} === $to) {
                return; // Повтор той же отметки не создаёт запись.
            }
            if ($order->{$field} !== $from || ($method !== null && $order->handover_method !== $method)) {
                Orders::reject('mark', 'Получение уже изменено, обновите страницу');
            }
            if ($needsReady && !Orders::ready($order, Orders::meetings($id))) {
                Orders::reject('mark', 'Сначала изделие должно быть готово к выдаче, без открытой примерки и незаписанного итога');
            }
            if ($needsReady && !Billing::settled($order)) {
                Orders::reject('mark', 'Ждём оплату: изделие отдаём после полной оплаты');
            }
            DB::table('orders')->where('id', $id)->update([$field => $to]);
            $change = self::record($id, $field, $from, $to, $user->id);
            // Отменённый заказ в CRM остаётся отменённым, даже когда вещь отдали.
            if ($field === 'handover_state' && $order->cancelled_at === null) {
                CrmSync::status($id, 'handover:'.$change, $to);
            }
            if ($field === 'handover_state' && $from === null && !Refunds::decided($id)) {
                Receipts::close($id);
            }
            Notices::status($id);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Возврат последней отметки выдачи или входящей доставки. В истории остаются обе записи. */
    public function undo(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate([
            'field' => ['required', 'string', Rule::in(['handover_state', 'inbound_state'])],
            'change' => 'required|integer|min:1',
        ]);
        $change = (int) $data['change'];

        DB::transaction(function () use ($request, $id, $data, $change) {
            $order = Orders::lock($id);
            $history = DB::table('order_handover_changes')->where('order_id', $id)->orderBy('id')->get();
            if ($history->contains('reverts_id', $change)) {
                return; // Повтор того же возврата.
            }
            $top = Handover::undoable($history, $data['field']);
            if (!$top || $top->id !== $change || $order->{$data['field']} !== $top->to_value) {
                Orders::reject('change', 'Получение уже изменено, обновите страницу');
            }
            DB::table('orders')->where('id', $id)->update([$data['field'] => $top->from_value]);
            $revert = self::record($id, $data['field'], $top->to_value, $top->from_value, $request->user()->id, $top->id);
            if ($data['field'] === 'handover_state' && $order->cancelled_at === null) {
                // Отметок не осталось — в CRM возвращается стадия.
                CrmSync::status($id, 'handover:'.$revert, $top->from_value ?? $order->stage);
            }
            if ($data['field'] === 'handover_state' && $top->from_value === null && !Refunds::decided($id)) {
                Receipts::reopen($id);
            }
            Notices::status($id);
        });
        return redirect('/atelier/orders/'.$id);
    }

    public function method(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $method = $request->validate(['method' => ['required', 'string', Rule::in(array_keys(Handover::METHODS))]])['method'];

        DB::transaction(function () use ($request, $id, $method) {
            $order = Orders::lock($id);
            if ($order->handover_method === $method) {
                return;
            }
            if (Handover::frozen($order)) {
                Orders::reject('method', 'Способ меняется только до выдачи');
            }
            $fields = ['handover_method' => $method];
            if ($method === 'pickup' && $order->delivery_price > 0) {
                if (Billing::open($id)?->delivery) {
                    Orders::reject('method', 'Сначала отзовите счёт с доставкой');
                }
                // Неоплаченная доставка больше не нужна, оплаченная остаётся до возврата.
                $fields['delivery_price'] = Billing::deliveryFloor($order, Billing::paid($id), Billing::deliveryPaid($id));
            }
            DB::table('orders')->where('id', $id)->update($fields);
            if (($fields['delivery_price'] ?? $order->delivery_price) !== $order->delivery_price) {
                CrmSync::totals($id);
            }
            self::record($id, 'handover_method', $order->handover_method, $method, $request->user()->id);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Регистрация отправления: служба и номер. Необязательна и не меняет состояние. */
    public function shipment(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $shipment = trim((string) $request->validate(['shipment' => 'nullable|string|max:120'])['shipment']);
        $shipment = $shipment === '' ? null : $shipment;

        DB::transaction(function () use ($request, $id, $shipment) {
            $order = Orders::lock($id);
            if ($order->shipment === $shipment) {
                return;
            }
            if ($order->handover_method !== 'delivery') {
                Orders::reject('shipment', 'Отправление указывается для доставки');
            }
            DB::table('orders')->where('id', $id)->update(['shipment' => $shipment]);
            self::record($id, 'shipment', $order->shipment, $shipment, $request->user()->id);
        });
        return redirect('/atelier/orders/'.$id);
    }
}
