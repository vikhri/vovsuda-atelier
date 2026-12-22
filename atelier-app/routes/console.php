<?php

use App\Employee;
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

// Проверка оповещения: та же цепочка report(), что у ошибок в запросах.
Artisan::command('atelier:alert-test', function () {
    report(new RuntimeException('Проверка оповещения со стенда'));
    $this->info('Ошибка записана в журнал; письмо уходит, если за 10 минут его ещё не было.');
})->purpose('Проверить журнал и письмо об ошибке');
