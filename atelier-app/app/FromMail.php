<?php

namespace App;

use Closure;
use Illuminate\Http\Request;

/**
 * Переход в кабинет или в заказ с другого сайта, например из почты в браузере. Cookie SameSite=Strict с ним не приходит,
 * и страница входа завела бы новую сессию поверх действующей. Поэтому сначала отвечаем страницей без cookie,
 * которая сама открывает тот же адрес: этот переход уже внутри сайта.
 */
class FromMail
{
    private const MARK = 'iz-pisma';

    public function handle(Request $request, Closure $next)
    {
        if (!$request->isMethod('GET') || $request->header('Sec-Fetch-Site') !== 'cross-site'
            || $request->hasCookie(config('session.cookie')) || $request->has(self::MARK)
            || !$request->is('atelier/kabinet', 'atelier/kabinet/*', 'atelier/orders', 'atelier/orders/*', 'atelier/requests/*')) {
            return $next($request);
        }
        $url = '/'.$request->path().'?'.http_build_query($request->query() + [self::MARK => 1]);
        return response()->view('return', ['url' => $url, 'title' => 'Открываем страницу', 'label' => 'Открыть'], 200, ['Cache-Control' => 'no-store']);
    }
}
