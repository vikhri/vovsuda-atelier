<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Middleware;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(web: __DIR__.'/../routes/web.php')
    ->withMiddleware(function (Middleware $middleware) {
        $middleware->web(append: [\Inertia\Middleware::class]);
        $middleware->redirectGuestsTo('/atelier/login');
    })
    ->withExceptions()
    ->create();
