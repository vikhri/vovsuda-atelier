<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Уведомления сотрудникам, см. App\Bell. Журнал начинается пустым: о прошлых событиях не сообщаем.
        Schema::create('staff_events', function (Blueprint $table) {
            $table->id();
            $table->string('kind');
            $table->string('value')->nullable();
            $table->foreignId('order_id')->nullable()->constrained()->cascadeOnDelete();
            $table->foreignId('request_id')->nullable()->constrained('order_requests')->cascadeOnDelete();
            $table->foreignId('created_by')->nullable()->constrained('employees'); // Пусто — клиент или программа.
            $table->timestamp('created_at');
        });
        // Последнее событие, о котором сотрудник знает. Пусто — ещё не заходил: отсчёт начнётся с первого входа.
        Schema::table('employees', fn (Blueprint $table) => $table->unsignedBigInteger('events_seen')->nullable());
        DB::table('employees')->update(['events_seen' => 0]);
    }

    public function down(): void
    {
        Schema::table('employees', fn (Blueprint $table) => $table->dropColumn('events_seen'));
        Schema::dropIfExists('staff_events');
    }
};
