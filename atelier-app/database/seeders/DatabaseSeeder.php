<?php

namespace Database\Seeders;

use App\CrmSync;
use App\Employee;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;

class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        // Демо-учётки с известными паролями — только для локального запуска и теста.
        if (!app()->environment('local', 'testing')) {
            throw new \RuntimeException('Demo seeder runs only in local and testing environments.');
        }
        foreach (['master', 'admin'] as $role) {
            $staff[$role] = Employee::firstOrCreate(['email' => "$role@atelier.test"], [
                'role' => $role, 'password' => Hash::make("demo-$role"), 'activated_at' => now(),
                'name' => ['master' => 'Мастер (демо)', 'admin' => 'Администратор (демо)'][$role],
            ]);
        }

        foreach (['Платье миди', 'Льняной жакет'] as $index => $garment) {
            DB::table('orders')->insertOrIgnore([
                'uuid' => '00000000-0000-4000-8000-00000000000'.$index,
                'customer' => ['Анна Примерова', 'Ирина Тестова'][$index],
                'phone' => '+7000000000'.$index,
                'email' => ['anna@example.test', 'irina@example.test'][$index],
                'garment' => $garment,
                'service' => ['pattern', 'custom'][$index],
                'stage' => ['prepay', 'work'][$index],
                'due' => today()->addDays(4 + $index)->toDateString(),
                'notes' => ['Уточнить длину на примерке', 'Ткань клиента'][$index],
                'price' => 2500000, 'deposit' => [1250000, 750000][$index],
                'created_by' => $staff['admin']->id, 'created_at' => now(),
            ]);
        }
        // Почта для кабинета клиентки у демо-заказов, созданных до неё.
        foreach (['anna@example.test', 'irina@example.test'] as $index => $email) {
            DB::table('orders')->where('uuid', '00000000-0000-4000-8000-00000000000'.$index)->whereNull('email')
                ->update(['email' => $email]);
        }

        // Демо-заказы попадают в очередь RetailCRM, как и созданные через форму.
        foreach (DB::table('orders')->where('uuid', 'like', '00000000-0000-4000-8000-%')->get() as $order) {
            CrmSync::order($order->id, $order->uuid, $order->handover_state ?? $order->stage);
        }

        // Заявка с формы без вложений: видна администратору над очередью.
        DB::table('order_requests')->insertOrIgnore([
            'uuid' => '00000000-0000-4000-8000-000000000010', 'customer' => 'Мария Заявкина', 'phone' => '+70000000010',
            'service' => 'repair', 'garment' => 'Пальто: укоротить рукава', 'desired_date' => today()->addDays(10)->toDateString(),
            'wishes' => 'Рукава на 2 см короче', 'heard_from' => 'instagram', 'utm_source' => 'demo',
            'consent_pd_at' => now(), 'consent_pd_version' => \App\RequestController::PD_VERSION,
            'status' => 'new', 'created_at' => now(),
        ]);
    }
}
