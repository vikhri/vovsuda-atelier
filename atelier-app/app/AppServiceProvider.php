<?php

namespace App;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\ServiceProvider;
use Illuminate\Support\Str;
use Inertia\Inertia;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $env = $this->app->environment();
        if (in_array($env, ['local', 'testing'], true)) {
            // Локальная сборка работает только из PHP CLI и встроенного сервера.
            if (!in_array(PHP_SAPI, ['cli', 'cli-server'], true)) {
                throw new \RuntimeException('Local and testing environments run only under PHP CLI.');
            }
            config($this->local($env));
        } elseif ($env === 'staging') {
            config($this->staging());
        } else {
            throw new \RuntimeException('Only local, testing and staging environments are supported.');
        }

        // Общее: без внешнего хранилища сессий, сессия и CSRF только под /atelier.
        config([
            'app.debug' => false,
            'filesystems.disks.local.serve' => false,
            // Вложения заявок: закрытый диск вне public, выдача только через RequestController::file.
            'filesystems.disks.local.root' => storage_path('app/private'),
            'database.default' => 'atelier',
            'session.driver' => 'file',
            'session.cookie' => 'vovsuda_atelier_'.$env,
            'session.files' => storage_path('framework/sessions/'.$env),
            'session.path' => '/atelier',
            'session.domain' => null,
            'session.same_site' => 'strict',
            'cache.default' => 'file',
            'queue.default' => 'sync',
            'auth.providers.users.model' => Employee::class,
            'inertia.history.encrypt' => true,
        ]);
    }

    public function boot(): void
    {
        Http::preventStrayRequests();
        // Попытки входа: 5 в минуту на почту с одного адреса и 30 в минуту на адрес.
        RateLimiter::for('atelier-login', fn (Request $request) => [
            Limit::perMinute(5)->by(Str::lower(trim((string) $request->input('email'))).'|'.$request->ip()),
            Limit::perMinute(30)->by($request->ip()),
        ]);
        // Заявки с формы: 30 в час с одного адреса, остальное отсекают ловушка и время заполнения.
        RateLimiter::for('atelier-request', fn (Request $request) => Limit::perHour(30)->by($request->ip()));
        // Кто вошёл, для шапки: имя (без имени — почта) и признак администратора.
        Inertia::share('me', fn () => ($user = Auth::user()) ? [
            'name' => $user->name ?: $user->email, 'admin' => $user->isAdmin(),
        ] : null);
        if ($this->app->environment('staging')) {
            URL::forceRootUrl(config('app.url'));
            URL::forceScheme('https');
        }
    }

    /** Локальная демонстрация и тест: SQLite в каталоге приложения, без чтения DB_* из окружения. */
    private function local(string $env): array
    {
        // Тест можно направить на MySQL только явной переменной ATELIER_TEST_MYSQL (CI).
        $mysql = $env === 'testing' ? getenv('ATELIER_TEST_MYSQL') : false;

        return [
            'app.url' => 'http://127.0.0.1:8123',
            'database.connections' => ['atelier' => $mysql ? self::mysql(['url' => $mysql]) : [
                'driver' => 'sqlite',
                'database' => database_path($env === 'testing' ? 'test.sqlite' : 'demo.sqlite'),
                'foreign_key_constraints' => true,
                'transaction_mode' => 'IMMEDIATE',
                'busy_timeout' => 5000,
            ]],
            'session.secure' => false,
            // Письма (коды входа клиентки) не отправляются, а пишутся в storage/logs/mail-<env>.log.
            'mail.default' => 'log',
            'mail.mailers.log' => ['transport' => 'log', 'channel' => 'mail'],
            'logging.channels.mail' => ['driver' => 'single', 'path' => storage_path('logs/mail-'.$env.'.log')],
            'logging.default' => 'single',
        ];
    }

    /** Закрытый стенд: всё из .env вне веб-корня, MySQL, HTTPS, журналы по дням, почта через sendmail. */
    private function staging(): array
    {
        $url = rtrim((string) env('APP_URL'), '/');
        if (!str_starts_with($url, 'https://')) {
            throw new \RuntimeException('APP_URL must use https on staging.');
        }

        return [
            'app.url' => $url,
            'database.connections' => ['atelier' => self::mysql([
                'host' => env('DB_HOST', 'localhost'),
                'port' => env('DB_PORT', '3306'),
                'database' => env('DB_DATABASE'),
                'username' => env('DB_USERNAME'),
                'password' => env('DB_PASSWORD'),
            ])],
            'session.secure' => true,
            'mail.default' => 'sendmail',
            'mail.mailers.sendmail' => ['transport' => 'sendmail', 'path' => env('MAIL_SENDMAIL_PATH', '/usr/sbin/sendmail -t -i')],
            'mail.from' => ['address' => env('MAIL_FROM_ADDRESS'), 'name' => 'Ателье VOVSUDA · стенд'],
            'logging.default' => 'daily',
            'logging.channels.daily.days' => 30,
            'atelier.alert_to' => env('ATELIER_ALERT_TO'),
        ];
    }

    private static function mysql(array $connection): array
    {
        return $connection + [
            'driver' => 'mysql',
            'charset' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
            'prefix' => '',
            'strict' => true,
            'engine' => 'InnoDB',
        ];
    }
}
