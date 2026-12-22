<?php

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
        // Проверка доступности без сессии и cookie: отвечает ok, только если доступна БД.
        then: fn () => Route::get('atelier/up', function () {
            DB::select('select 1');
            return response('ok', 200, ['Content-Type' => 'text/plain', 'Cache-Control' => 'no-store']);
        }),
    )
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->web(append: [\Inertia\Middleware::class], replace: [ValidateCsrfToken::class => \App\Csrf::class]);
        $middleware->redirectGuestsTo('/atelier/login');
    })
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->report(fn (Throwable $e) => App\Alert::error($e));
    })
    ->create();
