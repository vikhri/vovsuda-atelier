<?php

namespace App;

use Closure;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Http\Request;
use Illuminate\Session\NullSessionHandler;
use Illuminate\Support\Facades\Auth;
use Inertia\Inertia;

/**
 * Сессия сотрудника. Middleware завершает сессию заблокированного сотрудника и сессии,
 * начатые до блокировки или смены пароля (session_version), на первом же запросе.
 */
class StaffSession
{
    private const VERSION = 'staff_session_version';

    /** Новая сессия после входа: прежний идентификатор и CSRF-токен не переживают смену сотрудника. */
    public static function start(Request $request, Employee $employee): void
    {
        if (Auth::check()) {
            self::end($request);
        }
        Auth::login($employee);
        $request->session()->regenerate();
        $request->session()->put(self::VERSION, $employee->session_version);
    }

    /** Куда вести после входа: в заказ или заявку, ссылку на которые открыли до входа, иначе в очередь. Заявки — только администратору. */
    public static function target(Request $request): string
    {
        $path = (string) parse_url((string) $request->session()->pull('url.intended'), PHP_URL_PATH);
        $cards = $request->user()->isAdmin() ? 'orders|requests' : 'orders';
        return preg_match("#^/atelier/($cards)/\d+$#D", $path) ? $path : '/atelier/orders';
    }

    /**
     * Запрос отправила сама страница, а не сотрудник. Сессия продлевается, но не переписывается: иначе такой запрос,
     * попав между действием и ответом на него, стёр бы ошибку формы или одноразовую ссылку сотрудника.
     */
    public static function background(Request $request): void
    {
        $session = $request->session();
        $file = config('session.files').'/'.$session->getId();
        if (is_file($file)) {
            touch($file);
        }
        $session->setHandler(new NullSessionHandler);
    }

    public static function end(Request $request): void
    {
        Auth::logout();
        $request->session()->invalidate();
        $request->session()->regenerateToken();
        Inertia::clearHistory();
    }

    public function handle(Request $request, Closure $next)
    {
        $employee = $request->user();
        if ($employee && (!$employee->canSignIn()
            || $request->session()->get(self::VERSION) !== $employee->session_version)) {
            self::end($request);
            throw new AuthenticationException('Сессия завершена', [], '/atelier/login');
        }
        return $next($request);
    }
}
