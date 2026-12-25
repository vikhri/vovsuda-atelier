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
            // Вложения заявок и сообщений: закрытый диск вне public, выдача только через Files::send после проверки прав.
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
        // Наружу приложение ходит только в RetailCRM и ЮKassa и только когда они настроены.
        Http::preventStrayRequests();
        $allowed = array_filter([
            Crm::enabled() ? config('atelier.crm.url').'/api/*' : null,
            Yookassa::enabled() ? config('atelier.yookassa.url').'/v3/*' : null,
        ]);
        if ($allowed) {
            Http::allowStrayRequests(array_values($allowed));
        }
        // Попытки входа: 5 в минуту на почту с одного адреса и 30 в минуту на адрес.
        RateLimiter::for('atelier-login', fn (Request $request) => [
            Limit::perMinute(5)->by(Str::lower(trim((string) $request->input('email'))).'|'.$request->ip()),
            Limit::perMinute(30)->by($request->ip()),
        ]);
        // Заявки с формы: 30 в час с одного адреса, остальное отсекают ловушка и время заполнения.
        RateLimiter::for('atelier-request', fn (Request $request) => Limit::perHour(30)->by($request->ip()));
        // Оплата и проверка её итога: 60 в минуту на клиентку, страница сама спрашивает раз в 3 секунды.
        RateLimiter::for('atelier-pay', fn (Request $request) => Limit::perMinute(60)
            ->by((string) $request->session()->get(ClientController::SESSION, $request->ip())));
        // Страница оплаты по ссылке из письма: без сессии, поэтому по адресу.
        RateLimiter::for('atelier-pay-link', fn (Request $request) => Limit::perMinute(60)->by('pay-link|'.$request->ip()));
        // Кто вошёл, для шапки: имя (без имени — почта) и признак администратора.
        Inertia::share('me', fn () => ($user = Auth::user()) ? [
            'name' => $user->name ?: $user->email, 'admin' => $user->isAdmin(),
        ] : null);
        // В командах cron нет запроса: ссылки в письмах строятся от APP_URL.
        if ($this->app->environment('staging') || $this->app->runningInConsole()) {
            URL::forceRootUrl(config('app.url'));
        }
        if ($this->app->environment('staging')) {
            URL::forceScheme('https');
        }
    }

    /** Локальная демонстрация и тест: SQLite в каталоге приложения, без чтения DB_* из окружения. */
    private function local(string $env): array
    {
        // Тест можно направить на MySQL только явной переменной ATELIER_TEST_MYSQL (CI).
        $mysql = $env === 'testing' ? getenv('ATELIER_TEST_MYSQL') : false;
        // Тест передаёт заказы в имитацию RetailCRM на этой же машине (tests/crm.mjs), и никуда больше.
        $crm = $env === 'testing' ? (string) getenv('ATELIER_TEST_CRM') : '';
        if ($crm !== '' && !preg_match('~^http://127\.0\.0\.1:\d+$~D', $crm)) {
            throw new \RuntimeException('ATELIER_TEST_CRM must point to 127.0.0.1.');
        }
        // Оплата в тесте идёт в имитацию ЮKassa (tests/yookassa.mjs), в локальной сборке — в тестовый магазин из .env.
        $kassa = $env === 'testing' ? (string) getenv('ATELIER_TEST_YOOKASSA') : '';
        if ($kassa !== '' && !preg_match('~^http://127\.0\.0\.1:\d+$~D', $kassa)) {
            throw new \RuntimeException('ATELIER_TEST_YOOKASSA must point to 127.0.0.1.');
        }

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
            // Письма (коды входа и уведомления) не отправляются, а пишутся в storage/logs/mail-<env>.log.
            // Тест проверяет и сбой почты: порт 1 этой машины соединение не примет.
            'mail.default' => $env === 'testing' && getenv('ATELIER_TEST_MAIL_DOWN') ? 'smtp' : 'log',
            'mail.mailers.smtp' => ['transport' => 'smtp', 'host' => '127.0.0.1', 'port' => 1, 'timeout' => 5],
            'mail.mailers.log' => ['transport' => 'log', 'channel' => 'mail'],
            'logging.channels.mail' => ['driver' => 'single', 'path' => storage_path('logs/mail-'.$env.'.log')],
            'logging.default' => 'single',
            'atelier.crm' => $crm === '' ? null : self::crm($crm, [
                'CRM_KEY' => 'test-key', 'CRM_SITE' => 'atelier', 'CRM_CUSTOMER_SITES' => 'atelier,shop',
                'CRM_PAYMENT_TYPE' => 'atelier-cash',
            ]),
            'atelier.yookassa' => match (true) {
                $env === 'local' => self::yookassa(),
                $kassa !== '' => Yookassa::config('100500', 'test_key', $kassa),
                default => null,
            },
            // Тест включает чеки строкой «on,<налоговый режим>,<НДС>».
            'atelier.receipts' => $env === 'local' ? self::receipts()
                : Receipts::config(...array_pad(explode(',', (string) getenv('ATELIER_TEST_RECEIPTS')), 3, '')),
        ];
    }

    /** Закрытый стенд: всё из .env вне веб-корня, MySQL, HTTPS, журналы по дням, почта через sendmail. */
    private function staging(): array
    {
        $url = rtrim((string) env('APP_URL'), '/');
        if (!str_starts_with($url, 'https://')) {
            throw new \RuntimeException('APP_URL must use https on staging.');
        }
        $crm = rtrim((string) env('CRM_URL'), '/');
        if ($crm !== '' && !str_starts_with($crm, 'https://')) {
            throw new \RuntimeException('CRM_URL must use https.');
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
            // Стенд пишет уведомления только этим адресатам; пусто — никому.
            'atelier.notify_only' => array_values(array_filter(array_map(
                ClientCodes::normalize(...), explode(',', (string) env('NOTIFY_ONLY'))))),
            // Пустой CRM_URL выключает передачу; события копятся в crm_jobs.
            'atelier.crm' => $crm === '' ? null : self::crm($crm, array_combine($keys = [
                'CRM_KEY', 'CRM_SITE', 'CRM_CUSTOMER_SITES', 'CRM_ORDER_TYPE', 'CRM_STATUS_PREFIX',
                'CRM_PAYMENT_TYPE', 'CRM_PAYMENT_STATUS', 'CRM_REFUND_STATUS', 'CRM_CANCELLED_STATUS',
            ], array_map(fn ($key) => (string) env($key), $keys))),
            'atelier.yookassa' => self::yookassa(),
            'atelier.receipts' => self::receipts(),
        ];
    }

    /** Тестовый магазин ЮKassa. Пустые значения выключают онлайн-оплату. */
    private static function yookassa(): ?array
    {
        return Yookassa::config((string) env('YOOKASSA_SHOP_ID'), (string) env('YOOKASSA_SECRET_KEY'));
    }

    /** Чеки. Пустой RECEIPTS их выключает. */
    private static function receipts(): ?array
    {
        return Receipts::config((string) env('RECEIPTS'), (string) env('RECEIPT_TAX_SYSTEM'), (string) env('RECEIPT_VAT_CODE'));
    }

    /** Подключение к RetailCRM: коды магазина, типа заказа, статусов и оплаты — из справочников CRM. */
    private static function crm(string $url, array $env): array
    {
        $value = fn (string $key, ?string $default = null) => ($env[$key] ?? '') !== '' ? $env[$key]
            : ($default ?? throw new \RuntimeException($key.' is required when CRM_URL is set.'));
        $site = $value('CRM_SITE');

        return [
            'url' => $url, 'key' => $value('CRM_KEY'), 'site' => $site,
            // Где искать клиентку: по умолчанию только магазин ателье.
            'customer_sites' => array_map('trim', explode(',', $value('CRM_CUSTOMER_SITES', $site))),
            'order_type' => $value('CRM_ORDER_TYPE', 'atelier'),
            'status_prefix' => $value('CRM_STATUS_PREFIX', 'atelier-'),
            'payment_type' => $value('CRM_PAYMENT_TYPE'),
            'payment_status' => $value('CRM_PAYMENT_STATUS', 'paid'),
            'refund_status' => $value('CRM_REFUND_STATUS', 'returned'),
            'cancelled_status' => $value('CRM_CANCELLED_STATUS', 'cancel-other'),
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
