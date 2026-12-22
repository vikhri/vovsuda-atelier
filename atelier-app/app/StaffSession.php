<?php

namespace App;

use Closure;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Http\Request;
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
