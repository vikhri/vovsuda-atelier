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
            // Открывали заказ по ссылке — вернём к нему после входа.
            if ($request->isMethod('GET') && $request->is('atelier/kabinet/orders/*')) {
                $request->session()->put(ClientController::NEXT, (int) $request->route('id'));
            }
            return redirect('/atelier/kabinet/vhod');
        }
        return $next($request);
    }
}
