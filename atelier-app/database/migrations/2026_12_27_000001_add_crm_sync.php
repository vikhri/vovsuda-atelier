<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Внутренние ID RetailCRM: заказа — для ссылки, клиентки — чтобы не искать её заново.
        Schema::table('orders', function (Blueprint $table) {
            $table->unsignedBigInteger('crm_order_id')->nullable();
            $table->unsignedBigInteger('crm_customer_id')->nullable();
        });

        // Очередь передачи в RetailCRM: одно событие — одна запись, см. App\CrmSync.
        Schema::create('crm_jobs', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('key')->unique(); // Событие попадает в очередь один раз.
            $table->string('kind');
            $table->string('value'); // Статус на момент события или UUID платежа.
            $table->string('state')->default('pending');
            $table->unsignedInteger('attempts')->default(0);
            $table->timestamp('next_at')->nullable();
            $table->text('error')->nullable();
            $table->text('candidates')->nullable(); // Клиентки CRM на выбор администратору, только пока выбор не сделан.
            $table->boolean('new_customer')->default(false);
            $table->timestamp('created_at');
            $table->timestamp('done_at')->nullable();
            $table->index(['state', 'next_at']);
        });

        // Уже заведённые заказы уходят с текущим статусом и всеми платежами.
        foreach (DB::table('orders')->orderBy('id')->get(['id', 'uuid', 'stage', 'handover_state']) as $order) {
            $job = ['order_id' => $order->id, 'state' => 'pending', 'next_at' => now(), 'created_at' => now()];
            DB::table('crm_jobs')->insert($job + ['key' => 'order:'.$order->uuid, 'kind' => 'order',
                'value' => $order->handover_state ?? $order->stage]);
            foreach (DB::table('payments')->where('order_id', $order->id)->orderBy('created_at')->pluck('uuid') as $uuid) {
                DB::table('crm_jobs')->insert($job + ['key' => 'payment:'.$uuid, 'kind' => 'payment', 'value' => $uuid]);
            }
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_jobs');
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn(['crm_order_id', 'crm_customer_id']);
        });
    }
};
