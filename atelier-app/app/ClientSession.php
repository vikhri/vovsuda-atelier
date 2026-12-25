<?php

namespace App;

use Closure;
use Illuminate\Http\Request;

/** Кабинет клиентки открыт только после входа по коду: иначе — на страницу входа кабинета. */
class ClientSession
{
    public function handle(Request $request, Closure $next)
    {
        if (!$request->session()->has(ClientController::SESSION)) {
            // Оплату начали в кабинете, а продолжили по ссылке из письма: итог покажет её страница, без входа.
            if ($request->is('atelier/kabinet') && ($order = PayLinkController::find($request->query('oplata')))) {
                return redirect(PayLinkController::path($order->pay_token).'?itog=1');
            }
            // Открывали заказ по ссылке — вернём к нему после входа.
            if ($request->isMethod('GET') && $request->is('atelier/kabinet/orders/*')) {
                $request->session()->put(ClientController::NEXT, (int) $request->route('id'));
            }
            return redirect('/atelier/kabinet/vhod');
        }
        return $next($request);
    }
}
