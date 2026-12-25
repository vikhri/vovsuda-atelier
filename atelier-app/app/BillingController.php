<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\Rule;
use Inertia\Inertia;

/** Счета, цена и отмена заказа — администратор, оплата — клиентка. Правила — в Billing. */
class BillingController
{
    /** Выставить следующий счёт. Сумму считает сервер, администратор вводит только цену доставки. */
    public function invoice(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate([
            'kind' => ['required', 'string', Rule::in(array_keys(Billing::KINDS))],
            'work' => 'required|integer|min:0',
            'delivery' => OrderController::MONEY,
        ]);
        $delivery = OrderController::kopecks($data['delivery']);

        DB::transaction(function () use ($request, $id, $data, $delivery) {
            $order = Orders::lock($id);
            $paid = Billing::paid($id);
            // Уже оплаченная доставка остаётся в заказе.
            $total = max($delivery, $paid - $order->price, 0);
            $next = Billing::next($order, $paid, $total);
            $open = Billing::open($id);
            if ($open && $open->kind === $next['kind'] && $open->amount === $next['amount']) {
                return; // Повтор того же счёта.
            }
            if ($open) {
                Orders::reject('invoice', 'Счёт уже выставлен, обновите страницу');
            }
            if (!$next['kind']) {
                Orders::reject('invoice', $next['reason'] ?? 'Выставлять нечего, обновите страницу');
            }
            // Администратор видел эту сумму. Если с тех пор что-то изменилось, счёт не выставляем.
            if ($next['kind'] !== $data['kind'] || $next['amount'] - $next['delivery'] !== (int) $data['work']) {
                Orders::reject('invoice', 'Сумма изменилась, обновите страницу');
            }
            if ($order->email === null) {
                Orders::reject('invoice', 'Сначала укажите почту: счёт появится в кабинете клиента');
            }
            if ($next['delivery'] > 0 && $order->handover_method !== 'delivery') {
                Orders::reject('invoice', 'Для доставки выберите способ получения «Доставка»');
            }
            if ($next['amount'] < Billing::MIN) {
                Orders::reject('invoice', 'ЮKassa принимает платежи от 1 ₽');
            }
            if ($next['kind'] !== 'stage1') {
                if ($order->delivery_price !== $total) {
                    DB::table('orders')->where('id', $id)->update(['delivery_price' => $total]);
                    CrmSync::totals($id);
                }
            }
            $invoice = DB::table('invoices')->insertGetId([
                'order_id' => $id, 'kind' => $next['kind'], 'amount' => $next['amount'], 'delivery' => $next['delivery'],
                'state' => 'open', 'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
            Notices::invoice($id, $invoice);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Отозвать неоплаченный счёт. */
    public function revoke(Request $request, int $id, int $invoice)
    {
        abort_unless($request->user()->isAdmin(), 403);
        DB::transaction(function () use ($id, $invoice) {
            Orders::lock($id);
            $row = DB::table('invoices')->where('order_id', $id)->find($invoice);
            abort_unless($row, 404);
            if ($row->state === 'revoked') {
                return;
            }
            if ($row->state === 'paid') {
                Orders::reject('invoice', 'Счёт уже оплачен, обновите страницу');
            }
            Billing::ensureIdle($id, 'invoice');
            Billing::revoke($id);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Новая цена или доли этапов. Согласие с условиями клиентка даёт заново. */
    public function price(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate(['price' => OrderController::MONEY, 'deposit' => OrderController::MONEY]);

        DB::transaction(function () use ($request, $id, $data) {
            $order = Orders::lock($id);
            $price = OrderController::kopecks($data['price']);
            $deposit = $order->service === 'repair' ? 0 : OrderController::kopecks($data['deposit']);
            if ($order->price === $price && $order->deposit === $deposit) {
                return;
            }
            if (Orders::closed($order)) {
                Orders::reject('price', 'Заказ закрыт, цена не меняется');
            }
            if (Billing::open($id)) {
                Orders::reject('price', 'Сначала отзовите счёт');
            }
            Billing::checkStages($order->service, $price, $deposit);
            $paid = Billing::paid($id);
            if ($paid > 0 && Billing::staged($order) && $deposit !== $order->deposit) {
                Orders::reject('deposit', 'После первой оплаты цена первого этапа не меняется');
            }
            if ($price + $order->delivery_price < $paid) {
                Orders::reject('price', 'Цена меньше уже оплаченной суммы');
            }
            DB::table('orders')->where('id', $id)->update(['price' => $price, 'deposit' => $deposit]);
            CrmSync::totals($id);
            DB::table('order_price_changes')->insert([
                'order_id' => $id, 'from_price' => $order->price, 'to_price' => $price,
                'from_deposit' => $order->deposit, 'to_deposit' => $deposit,
                'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Отмена заказа: счёт отзывается, работа останавливается, вещь можно отдать без оплаты. */
    public function cancel(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $reason = trim($request->validate(['reason' => 'required|string|max:500'])['reason']);

        DB::transaction(function () use ($request, $id, $reason) {
            $order = Orders::lock($id);
            if ($order->cancelled_at !== null) {
                return;
            }
            if (Handover::frozen($order)) {
                Orders::reject('reason', 'Изделие уже выдано');
            }
            Billing::ensureIdle($id, 'reason');
            Billing::revoke($id);
            DB::table('orders')->where('id', $id)->update(['cancelled_at' => now()]);
            DB::table('order_cancellations')->insert([
                'order_id' => $id, 'reason' => $reason, 'created_by' => $request->user()->id, 'created_at' => now(),
            ]);
            CrmSync::cancelled($id);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Ошибочная отмена: заказ возвращается в работу с прежней стадией. */
    public function restore(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        DB::transaction(function () use ($request, $id) {
            $order = Orders::lock($id);
            if ($order->cancelled_at === null) {
                return;
            }
            if (Handover::frozen($order)) {
                Orders::reject('reason', 'Изделие уже выдано');
            }
            if (Refunds::any($id)) {
                Orders::reject('reason', 'По заказу уже был возврат. Оформите новый заказ');
            }
            DB::table('orders')->where('id', $id)->update(['cancelled_at' => null]);
            CrmSync::restored($id, $order->stage);
            DB::table('order_cancellations')->where('order_id', $id)->whereNull('reverted_at')
                ->update(['reverted_by' => $request->user()->id, 'reverted_at' => now()]);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Вернуть деньги по отменённому заказу за вычетом удержания. */
    public function refund(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $data = $request->validate([
            'withheld' => OrderController::MONEY, 'available' => 'required|integer|min:1', 'reason' => 'required|string|max:1000',
        ]);
        if (!Yookassa::enabled()) {
            Orders::reject('withheld', 'ЮKassa не подключена');
        }
        $parts = DB::transaction(fn () => Refunds::request(Orders::lock($id), OrderController::kopecks($data['withheld']),
            (int) $data['available'], trim($data['reason']), $request->user()->id));
        // Решение уже записано: если связь оборвётся, возврат доведёт atelier:payments.
        array_map(Refunds::process(...), $parts);
        return redirect('/atelier/orders/'.$id);
    }

    public function retryRefund(Request $request, int $id, int $refund)
    {
        abort_unless($request->user()->isAdmin(), 403);
        if ($uuid = Refunds::again($id, $refund)) {
            Refunds::process($uuid);
        }
        return redirect('/atelier/orders/'.$id);
    }

    public function retryReceipt(Request $request, int $id, int $receipt)
    {
        abort_unless($request->user()->isAdmin(), 403);
        Receipts::again($id, $receipt);
        Receipts::process($receipt);
        return redirect('/atelier/orders/'.$id);
    }

    public function manualReceipt(Request $request, int $id, int $receipt)
    {
        abort_unless($request->user()->isAdmin(), 403);
        Receipts::manual($id, $receipt);
        return redirect('/atelier/orders/'.$id);
    }

    /** Клиентка переходит к оплате. Чужой заказ — 404. */
    public function pay(Request $request, int $id)
    {
        $data = $request->validate(['invoice' => 'required|integer', 'terms' => 'boolean']);
        $email = $request->session()->get(ClientController::SESSION);
        if (!Yookassa::enabled()) {
            Orders::reject('pay', 'Онлайн-оплата пока недоступна');
        }
        try {
            $url = Billing::pay($id, function (object $order) use ($data, $email) {
                abort_unless($order->email === $email, 404);
                $invoice = Billing::open($order->id);
                if ($order->cancelled_at !== null || $invoice?->id !== (int) $data['invoice']) {
                    Orders::reject('pay', 'Счёт изменился, обновите страницу');
                }
                if (Terms::text($order) !== null && Terms::accepted($order) === null) {
                    if (!($data['terms'] ?? false)) {
                        Orders::reject('pay', 'Подтвердите условия заказа');
                    }
                    Terms::accept($order, $email);
                }
                return $invoice;
            });
        } catch (YookassaError $e) {
            Log::warning('ЮKassa: '.$e->getMessage());
            Orders::reject('pay', 'Не получилось открыть оплату. Попробуйте ещё раз через пару минут');
        }
        // Со страницы оплаты возвращаемся к этому же заказу.
        $request->session()->put(ClientController::PAYING, $id);
        return $url ? Inertia::location($url) : redirect('/atelier/kabinet/orders/'.$id);
    }

    /** Клиентка вернулась со страницы оплаты: узнать итог, не дожидаясь уведомления. */
    public function check(Request $request, int $id)
    {
        abort_unless(DB::table('orders')->where('id', $id)
            ->where('email', $request->session()->get(ClientController::SESSION))->exists(), 404);
        $invoice = Billing::open($id);
        $attempt = $invoice ? Billing::live($invoice->id) : null;
        if ($attempt?->yookassa_id) {
            try {
                Billing::refresh($attempt);
            } catch (YookassaError $e) {
                Log::warning('ЮKassa: '.$e->getMessage());
            }
        }
        return redirect('/atelier/kabinet/orders/'.$id);
    }

    /**
     * Уведомление ЮKassa, без входа. Содержимому не верим: берём только ID и спрашиваем саму ЮKassa.
     * Ответ не 200 — ЮKassa повторит уведомление, поэтому на чужие и уже обработанные отвечаем 200.
     */
    public static function notify(Request $request)
    {
        $id = $request->json('object.id');
        $attempt = is_string($id) && Yookassa::enabled()
            ? DB::table('payment_attempts')->where('yookassa_id', $id)->where('state', 'pending')->first() : null;
        if ($attempt) {
            try {
                Billing::refresh($attempt);
            } catch (YookassaError $e) {
                Log::warning('ЮKassa: '.$e->getMessage());
                return response('retry', 503, ['Content-Type' => 'text/plain']);
            }
        }
        $refund = is_string($id) && Yookassa::enabled()
            ? DB::table('refunds')->where('yookassa_id', $id)->where('state', 'pending')->value('uuid') : null;
        if ($refund && Refunds::process($refund) === 'error') {
            return response('retry', 503, ['Content-Type' => 'text/plain']);
        }
        return response('ok', 200, ['Content-Type' => 'text/plain']);
    }
}
