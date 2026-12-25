<?php

namespace App;

use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Оплата по ссылке из письма, без входа (#81). Страница без сессии и cookie: вход в кабинет она не даёт и не сбрасывает.
 * Показывает только заказ, изделие и счёт. GET ничего не создаёт: почтовые программы открывают ссылки сами.
 */
class PayLinkController
{
    public const TOKEN = '[A-Za-z0-9]{48}';

    public static function token(): string
    {
        return Str::random(48);
    }

    public static function path(string $token): string
    {
        return '/atelier/oplata/'.$token;
    }

    /** Заказ по ссылке; null — ссылка неверная или погашена сменой почты. */
    public static function find(mixed $token): ?object
    {
        if (!is_string($token) || !preg_match('/^'.self::TOKEN.'$/D', $token)) {
            return null;
        }
        $order = DB::table('orders')->where('pay_token', $token)->first();
        return $order?->pay_token === $token ? $order : null; // MySQL сравнивает без учёта регистра.
    }

    public function show(Request $request, string $token): Response
    {
        return self::page($token, checking: $request->has('itog'));
    }

    /** Кнопка «Оплатить»: только здесь появляются платёж и согласие с условиями. */
    public function pay(Request $request, string $token): Response|RedirectResponse
    {
        $order = self::find($token) ?? abort(404);
        try {
            $data = $request->validate(['invoice' => 'required|integer', 'terms' => 'boolean']);
            $url = BillingController::start($order->id, $data, fn (object $locked) => $locked->pay_token === $token, true);
        } catch (ValidationException $e) {
            $changed = Billing::open($order->id)?->id !== (int) $request->input('invoice');
            return self::page($token, $changed ? 'Счёт изменился. Проверьте сумму и нажмите ещё раз'
                : ($e->validator->errors()->first('pay') ?: 'Обновите страницу'));
        }
        return redirect()->away($url ?? url(self::path($token)), 303);
    }

    /** Клиент вернулся из ЮKassa: узнать итог, не дожидаясь уведомления. */
    public function check(string $token)
    {
        $order = self::find($token) ?? abort(404);
        BillingController::ask($order->id);
        $invoice = Billing::open($order->id);
        return response()->json(['wait' => $invoice && Billing::live($invoice->id)])->header('Cache-Control', 'no-store');
    }

    private static function page(string $token, ?string $error = null, bool $checking = false): Response
    {
        $order = self::find($token) ?? abort(404);
        $invoice = DB::table('invoices')->where('order_id', $order->id)->orderByDesc('id')->first();
        $state = match (true) {
            $order->cancelled_at !== null => 'cancelled',
            in_array($invoice?->state, ['open', 'paid'], true) => $invoice->state,
            default => 'none',
        };
        $open = $state === 'open';
        $started = $open && Billing::live($invoice->id)?->state === 'pending';

        return response()->view('pay', [
            'number' => $order->id, 'garment' => $order->garment, 'state' => $state, 'path' => self::path($token),
            'invoice' => $state === 'open' || $state === 'paid' ? $invoice : null,
            'terms' => $open && Terms::accepted($order) === null ? Terms::text($order) : null,
            'started' => $started, 'checking' => $checking && $started, 'online' => Yookassa::enabled(),
            // Счёт за это время оплатили или отозвали: состояние страницы говорит само.
            'error' => $open ? $error : null,
        ], $open && $error ? 422 : 200, [
            'Cache-Control' => 'no-store', 'Referrer-Policy' => 'no-referrer', 'X-Robots-Tag' => 'noindex, nofollow',
        ]);
    }
}
