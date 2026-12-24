<?php

use App\BillingController;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Foundation\Http\Middleware\ValidateCsrfToken;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        then: function () {
            // Проверка доступности без сессии и cookie: отвечает ok, только если доступна БД.
            Route::get('atelier/up', function () {
                DB::select('select 1');
                return response('ok', 200, ['Content-Type' => 'text/plain', 'Cache-Control' => 'no-store']);
            });
            // Уведомления ЮKassa: без сессии и CSRF, подлинность проверяется запросом к самой ЮKassa.
            Route::post('atelier/yookassa', [BillingController::class, 'notify'])->middleware('throttle:120,1');
            // Возврат со страницы оплаты. Cookie кабинета SameSite=Strict, с чужого сайта она не приходит, поэтому
            // страница без сессии сама переходит в кабинет: этот переход уже внутри сайта.
            Route::get('atelier/oplata', fn () => response()->view('return', [], 200, ['Cache-Control' => 'no-store']));
        },
    )
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->web(append: [\Inertia\Middleware::class], replace: [ValidateCsrfToken::class => \App\Csrf::class]);
        $middleware->redirectGuestsTo('/atelier/login');
    })
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->report(fn (Throwable $e) => App\Alert::error($e));
    })
    ->create();
