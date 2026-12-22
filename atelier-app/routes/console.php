<?php

use App\Employee;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Validator;

// Учётка сотрудника без сидера. Пароль спрашивается скрыто или читается из STDIN, в историю команд не попадает.
Artisan::command('atelier:employee {email} {role : admin или master} {--password-stdin : прочитать пароль из STDIN}',
    function (string $email, string $role) {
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
        Employee::forceCreate(['email' => $email, 'role' => $role, 'password' => Hash::make($password)]);
        $this->info("Создан $role $email");
    })->purpose('Создать учётку сотрудника');

// Проверка оповещения: та же цепочка report(), что у ошибок в запросах.
Artisan::command('atelier:alert-test', function () {
    report(new RuntimeException('Проверка оповещения со стенда'));
    $this->info('Ошибка записана в журнал; письмо уходит, если за 10 минут его ещё не было.');
})->purpose('Проверить журнал и письмо об ошибке');
