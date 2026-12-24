<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Чек, который ушёл в запросе. null — платёж без чека: чеки были выключены.
        Schema::table('payment_attempts', fn (Blueprint $table) => $table->text('receipt')->nullable());
        // null — чеков нет или платёж возвращается целиком.
        Schema::table('refunds', fn (Blueprint $table) => $table->text('receipt')->nullable());

        Schema::create('receipts', function (Blueprint $table) {
            $table->id();
            $table->uuid('uuid')->unique(); // Ключ идемпотентности закрывающего чека.
            $table->foreignId('order_id')->constrained();
            $table->string('kind'); // payment, refund, closing
            $table->foreignUuid('payment_uuid')->constrained('payments', 'uuid');
            $table->foreignId('refund_id')->nullable()->constrained();
            $table->unsignedBigInteger('amount');
            $table->text('data')->nullable(); // Закрывающий чек, как он ушёл в ЮKassa.
            $table->string('state'); // new, pending, succeeded, failed, manual
            $table->string('yookassa_id')->nullable()->unique();
            $table->string('error', 500)->nullable();
            $table->timestamp('send_at')->nullable();
            $table->timestamp('attempted_at')->nullable();
            $table->timestamp('created_at');
            $table->timestamp('closed_at')->nullable();
            $table->index('state');
        });
    }

    public function down(): void
    {
        if (DB::table('receipts')->exists()) {
            throw new RuntimeException('Есть чеки: откатывайте БД из бэкапа.');
        }
        Schema::dropIfExists('receipts');
        Schema::table('refunds', fn (Blueprint $table) => $table->dropColumn('receipt'));
        Schema::table('payment_attempts', fn (Blueprint $table) => $table->dropColumn('receipt'));
    }
};
