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
            return redirect('/atelier/kabinet/vhod');
        }
        return $next($request);
    }
}
