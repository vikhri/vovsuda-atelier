<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // deposit с этой миграции — цена первого этапа. У ремонта этапов нет, он оплачивается целиком.
        DB::table('orders')->where('service', 'repair')->update(['deposit' => 0]);

        Schema::table('orders', function (Blueprint $table) {
            $table->unsignedBigInteger('delivery_price')->default(0); // Доставка клиентке, сверх price.
            $table->timestamp('cancelled_at')->nullable();
        });

        Schema::create('order_cancellations', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('reason', 500);
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
            $table->foreignId('reverted_by')->nullable()->constrained('employees');
            $table->timestamp('reverted_at')->nullable();
        });

        Schema::create('order_price_changes', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->unsignedBigInteger('from_price');
            $table->unsignedBigInteger('to_price');
            $table->unsignedBigInteger('from_deposit');
            $table->unsignedBigInteger('to_deposit');
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });

        // С каким текстом условий согласилась клиентка. Другая цена или доли дают другой текст и новое согласие.
        Schema::create('order_terms', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->text('text');
            $table->string('email');
            $table->timestamp('created_at');
        });

        Schema::create('invoices', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('kind');
            $table->unsignedBigInteger('amount'); // Вместе с доставкой.
            $table->unsignedBigInteger('delivery')->default(0);
            $table->string('state')->default('open'); // open, paid, revoked
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
            $table->timestamp('closed_at')->nullable();
        });

        // Попытка оплатить счёт. uuid — ключ идемпотентности ЮKassa, затем uuid платежа и внешний ID в CRM.
        Schema::create('payment_attempts', function (Blueprint $table) {
            $table->uuid('uuid')->primary();
            $table->foreignId('invoice_id')->constrained();
            $table->unsignedBigInteger('amount');
            $table->string('state')->default('new'); // new, pending, succeeded, canceled
            $table->string('yookassa_id')->nullable()->unique();
            $table->text('url')->nullable();
            $table->string('reason')->nullable();
            $table->timestamp('created_at');
            $table->timestamp('closed_at')->nullable();
            $table->index('state');
        });

        // Платёж из ЮKassa записан без сотрудника. Прежние ручные записи остаются с автором.
        Schema::table('payments', function (Blueprint $table) {
            $table->foreignId('created_by')->nullable()->change();
            $table->foreignId('invoice_id')->nullable()->constrained();
            $table->string('yookassa_id')->nullable()->unique();
        });
    }

    public function down(): void
    {
        // Без счетов платежи ЮKassa не описать: откат схемы с такими платежами — только из бэкапа.
        if (DB::table('payments')->whereNull('created_by')->exists()) {
            throw new RuntimeException('Есть платежи ЮKassa: откатывайте БД из бэкапа.');
        }
        Schema::table('payments', function (Blueprint $table) {
            $table->dropForeign(['invoice_id']);
            $table->dropUnique(['yookassa_id']);
        });
        Schema::table('payments', function (Blueprint $table) {
            $table->dropColumn(['invoice_id', 'yookassa_id']);
        });
        Schema::table('payments', function (Blueprint $table) {
            $table->foreignId('created_by')->nullable(false)->change();
        });
        foreach (['payment_attempts', 'invoices', 'order_terms', 'order_price_changes', 'order_cancellations'] as $name) {
            Schema::dropIfExists($name);
        }
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn(['delivery_price', 'cancelled_at']);
        });
    }
};
