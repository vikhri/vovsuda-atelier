<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Решение администратора: сколько вернуть и что удержать.
        Schema::create('refund_requests', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->unsignedBigInteger('amount');
            $table->unsignedBigInteger('withheld');
            $table->string('reason', 1000); // Расчёт удержания, его видит и клиентка.
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });

        // Возврат в ЮKassa делается по каждому платежу отдельно. uuid — ключ идемпотентности и внешний ID в CRM.
        Schema::create('refunds', function (Blueprint $table) {
            $table->id();
            $table->uuid('uuid')->unique();
            $table->foreignId('request_id')->constrained('refund_requests');
            $table->foreignUuid('payment_uuid')->constrained('payments', 'uuid');
            $table->unsignedBigInteger('amount');
            $table->string('state')->default('new'); // new, pending, succeeded, failed, dropped
            $table->string('yookassa_id')->nullable()->unique();
            $table->string('error', 500)->nullable();
            $table->timestamp('attempted_at')->nullable();
            $table->timestamp('created_at');
            $table->timestamp('closed_at')->nullable();
            $table->index('state');
        });
    }

    public function down(): void
    {
        if (DB::table('refunds')->where('state', '!=', 'dropped')->exists()) {
            throw new RuntimeException('Есть возвраты ЮKassa: откатывайте БД из бэкапа.');
        }
        Schema::dropIfExists('refunds');
        Schema::dropIfExists('refund_requests');
    }
};
