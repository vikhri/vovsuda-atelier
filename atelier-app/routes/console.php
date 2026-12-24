<?php

use App\Billing;
use App\Crm;
use App\CrmError;
use App\CrmSync;
use App\Employee;
use App\Notices;
use App\Receipts;
use App\Refunds;
use App\Yookassa;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;

// Первая учётка стенда без сидера и без приглашения. Остальных сотрудников приглашает администратор
// в разделе «Сотрудники». Пароль спрашивается скрыто или читается из STDIN, в историю команд не попадает.
Artisan::command('atelier:employee {email} {role : admin или master} {--name= : имя для списка сотрудников}'
    .' {--password-stdin : прочитать пароль из STDIN}',
    function (string $email, string $role) {
        $email = Str::lower(trim($email));
        $password = $this->option('password-stdin')
            ? rtrim((string) fgets(STDIN), "\r\n")
            : (string) $this->secret('Пароль');
        $check = Validator::make(compact('email', 'role', 'password'), [
            'email' => 'required|email|max:255|unique:employees,email',
            'role' => 'required|in:admin,master',
            'password' => 'required|string|min:10',
        ]);
        if ($check->fails()) {
            $this->error(implode(' ', $check->errors()->all()));
            return 1;
        }
        if (!app()->environment('local', 'testing') && Employee::isDemoEmail($email)) {
            $this->error('Демо-почта на стенде запрещена');
            return 1;
        }
        Employee::forceCreate(['email' => $email, 'role' => $role, 'name' => $this->option('name'),
            'password' => Hash::make($password), 'activated_at' => now()]);
        $this->info("Создан $role $email");
    })->purpose('Создать учётку сотрудника');

// Пилот и стенд: нет демо-учёток и демо-паролей, есть действующий администратор. Запускается в stand.sh check.
Artisan::command('atelier:staff-check', function () {
    $problems = [];
    foreach (Employee::all() as $employee) {
        if (Employee::isDemoEmail($employee->email)) {
            $problems[] = "демо-почта $employee->email";
        }
        foreach (Employee::DEMO_PASSWORDS as $demo) {
            if ($employee->password !== '' && Hash::check($demo, $employee->password)) {
                $problems[] = "демо-пароль у $employee->email";
            }
        }
    }
    $admins = Employee::all()->filter(fn (Employee $e) => $e->isAdmin() && $e->canSignIn())->count();
    if ($admins === 0) {
        $problems[] = 'нет действующего администратора';
    }
    foreach ($problems as $problem) {
        $this->error($problem);
    }
    if ($problems) {
        return 1;
    }
    $this->info('Сотрудников '.Employee::count().", действующих администраторов $admins, демо-учёток нет");
})->purpose('Проверить учётки сотрудников перед пилотом');

// Cron раз в минуту. Без CRM_URL ничего не делает.
Artisan::command('atelier:crm-sync {--limit=200 : событий за запуск}', function () {
    if (!Crm::enabled()) {
        return 0;
    }
    ['sent' => $sent, 'problems' => $problems] = CrmSync::run((int) $this->option('limit'));
    if ($sent || $problems) {
        $this->info("RetailCRM: передано $sent, с ошибкой или вопросом $problems");
    }
    return 0;
})->purpose('Передать заказы, статусы и платежи в RetailCRM');

// Перевести часы командой --at. Работает только в локальной сборке и тесте.
$shift = function (?string $at): bool {
    if ($at && !app()->environment('local', 'testing')) {
        return false;
    }
    if ($at) {
        Carbon::setTestNow(Carbon::parse($at, 'UTC'));
    }
    return true;
};

// Cron раз в минуту: оплаты, о которых не дошло уведомление, незавершённые возвраты и чеки. Без ключей ЮKassa ничего не делает.
Artisan::command('atelier:payments {--limit=50 : попыток за запуск} {--at= : который сейчас час, UTC}', function () use ($shift) {
    if (!$shift($this->option('at'))) {
        $this->error('--at только для локальной проверки');
        return 1;
    }
    if (!Yookassa::enabled()) {
        return 0;
    }
    ['paid' => $paid, 'problems' => $problems] = Billing::run((int) $this->option('limit'));
    if ($paid || $problems) {
        $this->info("ЮKassa: оплачено $paid, с ошибкой $problems");
    }
    ['done' => $done, 'problems' => $problems] = Refunds::run((int) $this->option('limit'));
    if ($done || $problems) {
        $this->info("ЮKassa: возвращено $done, с ошибкой $problems");
    }
    ['done' => $done, 'problems' => $problems] = Receipts::run((int) $this->option('limit'));
    if ($done || $problems) {
        $this->info("ЮKassa: чеков зарегистрировано $done, с ошибкой $problems");
    }
    return 0;
})->purpose('Проверить незавершённые оплаты, возвраты и чеки в ЮKassa');

// Cron раз в минуту. --at переводит часы и работает только в локальной сборке и тесте.
Artisan::command('atelier:notify {--limit=100 : писем за запуск} {--at= : который сейчас час, UTC}', function () use ($shift) {
    if (!$shift($this->option('at'))) {
        $this->error('--at только для локальной проверки');
        return 1;
    }
    ['sent' => $sent, 'problems' => $problems] = Notices::run((int) $this->option('limit'));
    if ($sent || $problems) {
        $this->info("Уведомления: отправлено $sent, с ошибкой $problems");
    }
    return 0;
})->purpose('Отправить служебные уведомления');

// Настройка подключения: права ключа и справочники. Ничего не меняет в CRM.
Artisan::command('atelier:crm-check', function () {
    if (!Crm::enabled()) {
        $this->info('RetailCRM не подключена: CRM_URL пуст');
        return 0;
    }
    $config = config('atelier.crm');
    $problems = [];
    try {
        $key = Crm::get('credentials');
        $scopes = $key['scopes'] ?? [];
        foreach (array_diff(Crm::SCOPES, $scopes) as $scope) {
            $problems[] = "у ключа нет права $scope";
        }
        if ($extra = array_diff($scopes, Crm::SCOPES)) {
            $this->warn('Лишние права ключа: '.implode(', ', $extra));
        }
        if (($key['siteAccess'] ?? null) === 'access_full') {
            $this->warn('Ключ видит все магазины, лучше ограничить нужными');
        }
        $lists = [
            'sites' => ['магазин', array_unique([$config['site'], ...$config['customer_sites']])],
            'order-types' => ['тип заказа', [$config['order_type']], 'orderTypes'],
            'statuses' => ['статус', Crm::statuses()],
            'payment-types' => ['тип оплаты', [$config['payment_type']], 'paymentTypes'],
            'payment-statuses' => ['статус оплаты', [$config['payment_status'], $config['refund_status']], 'paymentStatuses'],
        ];
        foreach ($lists as $path => $list) {
            $rows = collect(Crm::get('v5/reference/'.$path)[$list[2] ?? $path] ?? [])->keyBy('code');
            foreach ($list[1] as $code) {
                if (!$rows->has($code)) {
                    $problems[] = "в CRM нет: $list[0] $code";
                } elseif (($rows[$code]['active'] ?? true) === false) {
                    $problems[] = "в CRM выключен: $list[0] $code";
                }
            }
        }
    } catch (CrmError $e) {
        $problems[] = $e->getMessage();
    }
    foreach ($problems as $problem) {
        $this->error($problem);
    }
    if ($problems) {
        return 1;
    }
    $this->info("RetailCRM $config[url], магазин $config[site]: права и справочники в порядке");
    return 0;
})->purpose('Проверить ключ и справочники RetailCRM');

// Проверка оповещения: та же цепочка report(), что у ошибок в запросах.
Artisan::command('atelier:alert-test', function () {
    report(new RuntimeException('Проверка оповещения со стенда'));
    $this->info('Ошибка записана в журнал; письмо уходит, если за 10 минут его ещё не было.');
})->purpose('Проверить журнал и письмо об ошибке');
